"""Office desks, storage, printers and planters."""
from __future__ import annotations

import math
import random
from collections.abc import Callable

import bmesh
from mathutils import Matrix, Vector

from minimac_kit import (AMBER, BLACK, BRASS, CHROME, GLOW, INK, TEAL, WHITE, ZINC, Model, Point, Side, Spec, basis,
                         box_sides, corner_hi, corner_lo, sector, shade, toward)

LAMINATE, LAMINATE_EDGE = "#e2dfd7", "#c3bfb5"
WARM_GREY, WARM_LIGHT, WARM_DARK = "#8d8981", "#bdb8ae", "#5d5953"
GRAPHITE, CHARCOAL, CORE = "#3b3f43", "#26292d", "#191c1f"
SLATE_PANEL, SLATE_EDGE, SLATE_STEEL = "#4d6274", "#3a4a58", "#5f7486"
OAK, OAK_EDGE, OAK_DARK, WALNUT = "#b48354", "#946a41", "#6e4f33", "#7b5638"
TEAL_DARK = "#1f8577"
PAPER, PAPER_WARM, CARTON = "#efece4", "#e8e3d6", "#b9966a"
HAZARD_LABEL, NAIL_DARK, ALLOY = "#e7b416", "#4a4e52", "#4a5a66"
GLASS_DARK, LCD, SCREEN, BULB = "#16212a", "#a9bba3", "#7fe0cf", "#fff1cf"
MACHINE, MACHINE_TRAY = "#dad7d0", "#cbc8c0"
SOIL, CERAMIC = "#3a2c20", "#e6e3dc"
LEAVES = ("#4b7936", "#3b672e", "#5c8a42", "#335829", "#6a994a")
SNAKE = ("#3a5f2e", "#4f7a37", "#2f5128", "#5d8340")
BINDERS = ("#4f6d86", "#2a8f84", "#3a3f44", "#9b958a", "#c9b48a", "#2c4560", "#6f7a4a", "#c99a3a", "#7d8a93")
BOOKS = ("#5b4636", "#2f4f5f", "#7a6a4f", "#3f5a3c", "#8b5a3a", "#45505a", "#a08a5c", "#2b3a45")
UP = Vector((0., 0., 1.))
FRONT = Vector((0., -1., 0.))
X_AXIS = Vector((1., 0., 0.))
KEY_ROWS = ((1., -.6, 1., 1., 1., 1., -.3, 1., 1., 1., 1., -.3, 1., 1., 1., 1.),
            (1.,) * 13 + (2.,),
            (1.5,) + (1.,) * 12 + (1.5,),
            (1.75,) + (1.,) * 11 + (2.25,),
            (2.25,) + (1.,) * 10 + (2.75,),
            (1.25, 1.25, 1.25, 6.25, 1.25, 1.25, 1.25, 1.25))
Limit = tuple[Point, Point]


def pt(values: list[float]) -> Point:
    return values[0], values[1], values[2]


def facing(y: float) -> Side:
    return Side(Vector((0., y, 0.)), X_AXIS.copy(), UP.copy(), FRONT.copy(), 1.)


def mark(m: Model) -> int:
    return len(m.bm.verts)


def place(m: Model, start: int, angle: float, offset: Point) -> None:
    turn = Matrix.Rotation(angle, 3, "Z")
    shift = Vector(offset)
    for vert in list(m.bm.verts)[start:]:
        vert.co = turn @ vert.co + shift


def transform(m: Model, start: int, matrix: Matrix) -> None:
    for vert in list(m.bm.verts)[start:]:
        vert.co = matrix @ vert.co


def steel(m: Model, lo: Point, hi: Point, color: str, dents: int) -> None:
    m.slab(lo, hi, color, "paint", .003, dents=dents, dent_depth=.0028, step=.025)


def enclose(m: Model, start: int) -> None:
    verts = list(m.bm.verts)[start:]
    if not verts:
        return
    xs, ys, zs = [v.co.x for v in verts], [v.co.y for v in verts], [v.co.z for v in verts]
    m.solid((min(xs), min(ys), max(0., min(zs))), (max(xs), max(ys), max(zs)))


def put(m: Model, build: Callable[[Model], None], angle: float, offset: Point, solid: bool = False) -> None:
    start = mark(m)
    build(m)
    place(m, start, angle, offset)
    if solid:
        enclose(m, start)


def rounded(cx: float, cy: float, w: float, d: float, r: float, n: int) -> list[tuple[float, float]]:
    r = min(r, w / 2 - 1e-4, d / 2 - 1e-4)
    out = []
    for sx, sy, a0 in ((1., 1., 0.), (-1., 1., .5 * math.pi), (-1., -1., math.pi), (1., -1., 1.5 * math.pi)):
        ox, oy = cx + sx * (w / 2 - r), cy + sy * (d / 2 - r)
        for i in range(n + 1):
            a = a0 + .5 * math.pi * i / n
            out.append((ox + r * math.cos(a), oy + r * math.sin(a)))
    return out


def corners(m: Model, hero: int) -> int:
    return hero if m.hero else 1


def laminate(m: Model, lo: Point, hi: Point, face: str, edge: str, part: str = "plastic", worn: bool = False) -> None:
    if not m.hero:
        m.box(lo, hi, face, part, .0015, 1)
        return
    size = [b - a for a, b in zip(lo, hi)]
    thin = min(range(3), key=lambda i: size[i])
    first, second = [i for i in range(3) if i != thin]
    band = min(.0012, size[first] / 4, size[second] / 4)
    core_lo, core_hi = list(lo), list(hi)
    for axis in (first, second):
        core_lo[axis] += band
        core_hi[axis] -= band
    if worn:
        m.slab(pt(core_lo), pt(core_hi), face, part, .0008, dents=m.rng.randrange(1, 4), dent_depth=.0007, step=.03)
    else:
        m.box(pt(core_lo), pt(core_hi), face, part, .0006, 1)
    for axis in (first, second):
        for at_end in (False, True):
            strip_lo, strip_hi = list(lo), list(hi)
            if at_end:
                strip_lo[axis] = hi[axis] - band
            else:
                strip_hi[axis] = lo[axis] + band
            if axis == second:
                strip_lo[first] += band
                strip_hi[first] -= band
            m.box(pt(strip_lo), pt(strip_hi), edge, part, .0004, 1)


def side_laminate(m: Model, side: Side, u0: float, v0: float, u1: float, v1: float, d0: float, d1: float, face: str,
                  edge: str, part: str = "plastic") -> None:
    a, b = side.at(u0, v0, d0), side.at(u1, v1, d1)
    laminate(m, corner_lo(a, b), corner_hi(a, b), face, edge, part)


def dome(m: Model, center: Vector, rx: float, ry: float, rz: float, color: str, part: str, segments: int) -> None:
    piece = bmesh.new()
    rings = max(2, segments // 4)
    bands = []
    for i in range(rings):
        lat = .5 * math.pi * i / rings
        bands.append([piece.verts.new(center + Vector((math.cos(lat) * math.cos(a) * rx, math.cos(lat) * math.sin(a) * ry,
                                                       math.sin(lat) * rz)))
                      for a in (2 * math.pi * k / segments for k in range(segments))])
    apex = piece.verts.new(center + Vector((0., 0., rz)))
    piece.faces.new(bands[0])
    for low, high in zip(bands, bands[1:]):
        for k in range(segments):
            j = (k + 1) % segments
            piece.faces.new((low[k], low[j], high[j], high[k]))
    for k in range(segments):
        piece.faces.new((bands[-1][k], bands[-1][(k + 1) % segments], apex))
    m.merge(piece, color, part)


def ring_face(m: Model, side: Side, u: float, v: float, depth: float, r_in: float, r_out: float, thick: float,
              color: str, part: str, segments: int) -> None:
    half = max(3, segments // 2)
    for start in (0., math.pi):
        points = [(u + x, v + y) for x, y in sector(r_in, r_out, start, start + math.pi, half)]
        m.face_prism(side, points, depth - thick, depth, color, part)


def spring(m: Model, a: Vector, b: Vector, radius: float, wire: float, turns: int, color: str) -> None:
    if not m.hero:
        return
    axis = b - a
    rotation = toward(axis).to_3x3()
    steps = turns * 8
    points = [a + rotation @ Vector((radius * math.cos(math.pi * k / 4), radius * math.sin(math.pi * k / 4),
                                     axis.length * k / steps)) for k in range(steps + 1)]
    for p, q in zip(points, points[1:]):
        m.rod(p, q, wire, color, "metal", 5)


def leaf(m: Model, base: Vector, heading: float, rise: float, length: float, width: float, droop: float, color: str,
         segments: int, limit: Limit) -> None:
    flat = Vector((math.cos(heading), math.sin(heading), 0.))
    lateral = Vector((-math.sin(heading), math.cos(heading), 0.))
    spine = [base.copy()]
    for i in range(segments):
        angle = rise - droop * (i + .5) / segments
        spine.append(spine[-1] + (flat * math.cos(angle) + UP * math.sin(angle)) * (length / segments))
    spans = [max(.0015, width * math.sin(math.pi * min(.97, (i / segments) ** .75))) for i in range(segments + 1)]
    lo, hi = limit
    scale = 1.
    for p, span in zip(spine, spans):
        for axis in range(3):
            offset = p[axis] - base[axis]
            margin = span / 2 + .002 if axis < 2 else .003
            room = (hi[axis] - base[axis] if offset > 0 else base[axis] - lo[axis]) - margin
            if abs(offset) > 1e-6 and abs(offset) > room:
                scale = min(scale, max(.05, room / abs(offset)))
    spine = [base + (p - base) * scale for p in spine]
    spans = [s * max(scale, .5) for s in spans]
    piece = bmesh.new()
    rows = []
    for i, (p, span) in enumerate(zip(spine, spans)):
        tangent = (spine[min(segments, i + 1)] - spine[max(0, i - 1)]).normalized()
        normal = tangent.cross(lateral).normalized()
        fold = normal * span * .09
        top = [p + lateral * span / 2 - fold, p + normal * .0005, p - lateral * span / 2 - fold]
        thick = normal * .0016
        rows.append([piece.verts.new(v) for v in top] + [piece.verts.new(v - thick) for v in top])
    for r0, r1 in zip(rows, rows[1:]):
        for quad in ((r0[0], r0[1], r1[1], r1[0]), (r0[1], r0[2], r1[2], r1[1]), (r0[4], r0[3], r1[3], r1[4]),
                     (r0[5], r0[4], r1[4], r1[5]), (r0[3], r0[0], r1[0], r1[3]), (r0[2], r0[5], r1[5], r1[2])):
            piece.faces.new(quad)
    for row in (rows[0], rows[-1]):
        piece.faces.new((row[0], row[3], row[4], row[1]))
        piece.faces.new((row[1], row[4], row[5], row[2]))
    m.merge(piece, color, "foliage")


def text_lines(m: Model, side: Side, u0: float, u1: float, v0: float, v1: float, depth: float, lines: int,
               rng: random.Random, color: str = INK) -> None:
    pitch = (v1 - v0) / lines
    for k in range(lines):
        v = v1 - (k + .5) * pitch
        length = (u1 - u0) * rng.uniform(.4, 1.)
        m.plate(side, u0, v - pitch * .17, u0 + length, v + pitch * .17, depth - .0003, depth, color, "label")


def bar_handle(m: Model, side: Side, u: float, v: float, length: float, depth: float, vertical: bool = False,
               color: str = CHROME, radius: float = .005, stand: float = .02) -> None:
    along = side.v if vertical else side.u
    for t in (-.5, .5):
        a, b = (u, v + t * length) if vertical else (u + t * length, v)
        m.cylinder(side.at(a, b, depth - stand / 2), side.n, radius * .9, stand, color, "metal", m.seg(16, 6))
        if m.hero:
            m.cylinder(side.at(a, b, depth - .0008), side.n, radius * 1.7, .0016, shade(color, .8), "metal", 16)
    m.cylinder(side.at(u, v, depth - stand - radius), along, radius, length + 2.6 * radius, color, "metal",
               m.seg(20, 6), bevel=m.pick(radius * .35, 0.))


def lock(m: Model, side: Side, u: float, v: float, depth: float, key: bool = False) -> None:
    m.cylinder(side.at(u, v, depth - .002), side.n, .0105, .004, CHROME, "metal", m.seg(24, 8), bevel=m.pick(.0008, 0.))
    if not m.hero:
        return
    m.cylinder(side.at(u, v, depth - .0045), side.n, .0072, .001, ZINC, "metal", 20)
    frame = Matrix((side.u, side.v, side.n)).transposed().to_4x4()
    if not key:
        m.block((.0016, .0075, .0008), Matrix.Translation(side.at(u, v, depth - .005)) @ frame, BLACK, "metal")
        return
    m.block((.0016, .0075, .006), Matrix.Translation(side.at(u, v, depth - .007)) @ frame, BRASS, "metal")
    m.block((.02, .024, .0022), Matrix.Translation(side.at(u, v - .008, depth - .0105)) @ frame, BRASS, "metal", .002)
    ring_face(m, side, u, v - .028, depth - .0095, .0085, .0105, .0018, ZINC, "metal", 24)
    m.plate(side, u - .011, v - .066, u + .011, v - .037, depth - .0105, depth - .0085, TEAL, "plastic", .002)
    m.plate(side, u - .007, v - .06, u + .007, v - .045, depth - .0108, depth - .0105, WHITE, "label")


def label_holder(m: Model, side: Side, u: float, v: float, width: float, height: float, depth: float,
                 text: str) -> None:
    u0, u1, v0, v1 = u - width / 2, u + width / 2, v - height / 2, v + height / 2
    m.plate(side, u0, v0, u1, v1, depth - .001, depth, CHROME, "metal", m.pick(.0004, 0.))
    m.plate(side, u0 + .008, v0 + .004, u1 - .008, v1 - .004, depth - .0016, depth - .001, WHITE, "label")
    if not m.hero:
        return
    for a0, b0, a1, b1 in ((u0, v1 - .004, u1, v1), (u0, v0, u1, v0 + .005), (u0, v0, u0 + .008, v1),
                           (u1 - .008, v0, u1, v1)):
        m.plate(side, a0, b0, a1, b1, depth - .0026, depth - .001, CHROME, "metal")
    if text:
        size = height * .42
        m.digits(side, u - len(text) * size * .42, v - size / 2, text, size, depth - .0016, INK)
    for a in (u0 + .004, u1 - .004):
        m.rivet(side.at(a, v, depth - .0026), side.n)


def drawer_pull(m: Model, side: Side, u: float, v: float, length: float, depth: float) -> None:
    m.plate(side, u - length / 2, v - .012, u + length / 2, v + .014, depth - .004, depth, CHROME, "metal",
            m.pick(.0015, 0.))
    m.cylinder(side.at(u, v - .012, depth - .009), side.u, .005, length, CHROME, "metal", m.seg(20, 6))
    if not m.hero:
        return
    for t in (-1., 1.):
        m.cylinder(side.at(u + t * length / 2, v - .012, depth - .009), side.u, .0056, .004, shade(CHROME, .8),
                   "metal", 20)
        m.screw(side.at(u + t * (length / 2 - .007), v + .008, depth - .004), side.n)
    m.plate(side, u - length / 2 + .016, v - .006, u + length / 2 - .016, v + .009, depth - .0045, depth - .004,
            CORE, "metal")


def glide(m: Model, x: float, y: float) -> None:
    m.cylinder((x, y, .006), "Z", .018, .012, CHARCOAL, "rubber", m.seg(20, 6), bevel=m.pick(.002, 0.))
    if m.hero:
        m.cylinder((x, y, .015), "Z", .006, .008, ZINC, "metal", 12)


def castor(m: Model, x: float, y: float, radius: float, heading: float) -> None:
    axle = Vector((math.cos(heading), math.sin(heading), 0.))
    hub = Vector((x, y, radius))
    for sign in (-1., 1.):
        m.cylinder(hub + axle * sign * radius * .5, axle, radius, radius * .72, CHARCOAL, "rubber", m.seg(18, 6),
                   bevel=m.pick(radius * .18, 0.))
        if m.hero:
            m.cylinder(hub + axle * sign * radius * .88, axle, radius * .42, radius * .06, GRAPHITE, "plastic", 14)
    turn = Matrix.Rotation(heading, 4, "Z")
    m.block((radius * .24, radius * 1.6, radius * 1.4), Matrix.Translation(hub + Vector((0., 0., radius * .35))) @ turn,
            GRAPHITE, "plastic")
    m.block((radius * 1.9, radius * 1.25, radius * .3), Matrix.Translation(hub + Vector((0., 0., radius * 1.1))) @ turn,
            GRAPHITE, "plastic", m.pick(radius * .1, 0.))
    m.cylinder((x, y, radius * 2.25 + .008), "Z", radius * .3, .016, ZINC, "metal", m.seg(12, 6))


def grommet(m: Model, x: float, y: float, z: float) -> None:
    m.cylinder((x, y, z + .001), "Z", .04, .002, CHARCOAL, "plastic", m.seg(32, 8), bevel=m.pick(.0006, 0.))
    if not m.hero:
        return
    m.cylinder((x, y, z + .0026), "Z", .031, .0012, BLACK, "plastic", 32)
    m.box((x - .022, y - .0035, z + .0028), (x + .022, y + .0035, z + .0036), GRAPHITE, "plastic")


def perforated(m: Model, side: Side, u0: float, v0: float, u1: float, v1: float, d0: float, d1: float,
               color: str) -> None:
    m.side_panel(side, u0, v0, u1, v1, d0, d1, color, "paint", .003, 1)
    if not m.hero:
        return
    pitch, rise = .032, .0176
    cols = int((u1 - u0 - .06) / pitch)
    rows = int((v1 - v0 - .06) / rise)
    left = (u0 + u1) / 2 - cols * pitch / 2
    bottom = (v0 + v1) / 2 - rows * rise / 2
    for j in range(rows):
        for i in range(cols - j % 2):
            u = left + (i + .5 + .5 * (j % 2)) * pitch
            v = bottom + (j + .5) * rise
            m.plate(side, u - .009, v - .0022, u + .009, v + .0022, d0 - .0002, d0 + .0006, CORE, "paint")


def papers(m: Model, x: float, y: float, z: float, angle: float, sheets: int, seed: int) -> float:
    thick = .0011
    if not m.hero:
        m.block((.21, .297, thick * sheets), Matrix.Translation((x, y, z + thick * sheets / 2)) @
                Matrix.Rotation(angle, 4, "Z"), PAPER, "label")
        return z + thick * sheets
    rng = random.Random(seed)
    turn, sx, sy = angle, x, y
    for k in range(sheets):
        turn = angle + rng.uniform(-.05, .05)
        sx, sy = x + rng.uniform(-.005, .005), y + rng.uniform(-.005, .005)
        m.block((.21, .297, thick), Matrix.Translation((sx, sy, z + thick * (k + .5))) @ Matrix.Rotation(turn, 4, "Z"),
                PAPER if k % 3 else PAPER_WARM, "label")
    top = z + thick * sheets
    sheet = Matrix.Translation((sx, sy, top)) @ Matrix.Rotation(turn, 4, "Z")
    for k in range(14):
        length = rng.uniform(.08, .17)
        m.block((length, .0032, .0003), sheet @ Matrix.Translation((-.085 + length / 2, .125 - k * .017, .00015)), INK,
                "label")
    return top


def paper_pile(m: Model, sheets: int, seed: int) -> None:
    papers(m, 0., 0., 0., 0., sheets, seed)


def keycap(m: Model, x: float, y: float, width: float, depth: float, z: float, color: str) -> None:
    m.box((x - width / 2, y - depth / 2, z), (x + width / 2, y + depth / 2, z + .0085), color, "plastic", .0018, 2)


def keyboard(m: Model) -> None:
    unit = .019
    width, depth = 23.8 * unit, 6.8 * unit
    m.box((-width / 2, -depth / 2, 0.), (width / 2, depth / 2, .018), CHARCOAL, "plastic", m.pick(.005, .003))
    left = -width / 2 + .5 * unit
    rows = [depth / 2 - .6 * unit - r * unit - (.35 * unit if r else 0.) for r in range(6)]
    if not m.hero:
        for x0, x1 in ((left, left + 15 * unit), (left + 15.4 * unit, left + 18.4 * unit),
                       (left + 18.8 * unit, left + 22.8 * unit)):
            m.box((x0, rows[5] - unit / 2, .018), (x1, rows[0] + unit / 2, .024), GRAPHITE, "plastic")
        return
    key = "#34383c"
    for r, row in enumerate(KEY_ROWS):
        x = left
        for units in row:
            if units < 0:
                x -= units * unit
                continue
            keycap(m, x + units * unit / 2, rows[r], units * unit - .0034, unit - .0034, .016, key)
            x += units * unit
    nav = left + 15.4 * unit
    for r, cols in ((0, 3), (1, 3), (2, 3), (5, 3)):
        for c in range(cols):
            keycap(m, nav + (c + .5) * unit, rows[r], unit - .0034, unit - .0034, .016, key)
    keycap(m, nav + 1.5 * unit, rows[4], unit - .0034, unit - .0034, .016, key)
    pad = left + 18.8 * unit
    for r in range(1, 6):
        for c in range(4):
            keycap(m, pad + (c + .5) * unit, rows[r], unit - .0034, unit - .0034, .016, key)
    for k in range(3):
        x = pad + (k + .7) * unit
        m.box((x - .002, rows[0] - .002, .018), (x + .002, rows[0] + .002, .0186), GLOW, "glow")


def mouse_set(m: Model) -> None:
    m.prism(rounded(0., 0., .25, .21, .02, corners(m, 5)), 0., .003, CHARCOAL, "fabric", "Z", m.pick(.001, 0.))
    dome(m, Vector((.02, .01, .003)), .031, .056, .034, CHARCOAL, "plastic", m.seg(28, 8))
    if not m.hero:
        return
    m.cylinder((.02, .036, .03), "X", .0065, .0055, BLACK, "rubber", 16)
    m.box((.0172, .02, .029), (.0228, .05, .0318), CORE, "plastic")
    m.box((-.0118, -.01, .012), (-.0098, .02, .019), GRAPHITE, "plastic", .0005, 1)


def monitor_head(m: Model, sw: float, sh: float) -> None:
    m.box((-sw / 2, 0., -sh / 2), (sw / 2, .018, sh / 2), CHARCOAL, "plastic", m.pick(.004, .002))
    m.box((-sw / 2 + .007, -.0012, -sh / 2 + .02), (sw / 2 - .007, .001, sh / 2 - .007), GLASS_DARK, "glass")
    m.box((-sw * .34, .017, -sh * .36), (sw * .34, .048, sh * .3), GRAPHITE, "plastic", m.pick(.014, .004))
    m.box((sw / 2 - .03, -.0012, -sh / 2 + .007), (sw / 2 - .026, .001, -sh / 2 + .011), GLOW, "glow")
    if not m.hero:
        return
    m.box((-.025, -.0009, -sh / 2 + .006), (.025, .001, -sh / 2 + .012), shade(CHARCOAL, 1.6), "plastic")
    for k in range(5):
        x = sw / 2 - .06 - k * .022
        m.box((x - .006, .004, -sh / 2 - .0018), (x + .006, .012, -sh / 2 + .001), BLACK, "plastic", .0006, 1)
    for k in range(9):
        x = -sw * .28 + k * sw * .07
        m.box((x - .012, .0476, sh * .1), (x + .012, .0492, sh * .24), CORE, "plastic")
    m.box((-.055, .047, -.085), (.055, .054, .025), ZINC, "metal", .002)
    for x in (-.04, .04):
        for z in (-.07, .01):
            m.screw(Vector((x, .054, z)), Vector((0., 1., 0.)))
    for k in range(3):
        x = -.12 + k * .03
        m.box((x - .009, .03, -sh * .36 - .0005), (x + .009, .042, -sh * .36 + .006), CORE, "plastic")


def arm_link(m: Model, a: Vector, b: Vector) -> None:
    middle, direction = (a + b) / 2, b - a
    m.block((direction.length, .042, .03), Matrix.Translation(middle) @ basis(direction, UP), GRAPHITE, "metal",
            m.pick(.008, .004))
    if not m.hero:
        return
    m.block((direction.length * .72, .03, .006), Matrix.Translation(middle + UP * .016) @ basis(direction, UP), CHARCOAL,
            "plastic", .002)
    for t in (-.3, .3):
        m.screw(middle + direction * t + UP * .015, UP)


def monitor_arm(m: Model, reach: float, height: float, sw: float, sh: float) -> None:
    m.cylinder((0., 0., .005), "Z", .055, .01, GRAPHITE, "metal", m.seg(36, 10), bevel=m.pick(.002, 0.))
    top = height + .05
    m.cylinder((0., 0., top / 2), "Z", .017, top, GRAPHITE, "metal", m.seg(24, 8))
    m.cylinder((0., 0., top + .006), "Z", .019, .012, CHARCOAL, "plastic", m.seg(24, 8), bevel=m.pick(.003, 0.))
    collar = height - .05
    m.cylinder((0., 0., collar), "Z", .026, .05, CHARCOAL, "plastic", m.seg(24, 8), bevel=m.pick(.004, 0.))
    elbow = Vector((.16, -reach * .5, collar + .01))
    wrist = Vector((0., -reach + .085, height - .03))
    arm_link(m, Vector((0., 0., collar)), elbow)
    m.cylinder(elbow, "Z", .022, .06, CHARCOAL, "plastic", m.seg(24, 8), bevel=m.pick(.003, 0.))
    arm_link(m, elbow, wrist)
    m.cylinder(wrist, "Z", .02, .05, CHARCOAL, "plastic", m.seg(24, 8), bevel=m.pick(.003, 0.))
    m.cylinder(wrist + Vector((0., -.02, .03)), "X", .016, .06, GRAPHITE, "metal", m.seg(20, 8))
    m.box((-.025, -reach + .052, height - .04), (.025, wrist.y - .01, height + .045), GRAPHITE, "metal",
          m.pick(.003, 0.))
    if m.hero:
        for p in (Vector((0., 0., collar + .026)), elbow + Vector((0., 0., .031)), wrist + Vector((0., 0., .026))):
            m.cylinder(p, "Z", .011, .004, ZINC, "metal", 16)
        m.cylinder((0., 0., .0115), "Z", .02, .003, ZINC, "metal", 20)
        cable = [Vector((.03, -reach + .06, height - .06)), wrist + Vector((.03, 0., -.025)),
                 elbow + Vector((.03, 0., -.025)), Vector((.03, .0, collar - .03)), Vector((.03, .01, .1)),
                 Vector((.03, .02, .012))]
        m.tube(cable, .0035, BLACK, "plastic", 8)
    start = mark(m)
    monitor_head(m, sw, sh)
    place(m, start, 0., (0., -reach, height))


def monitor_stand(m: Model, sw: float, sh: float, height: float) -> None:
    m.prism(rounded(0., .05, .24, .17, .03, corners(m, 6)), 0., .012, GRAPHITE, "metal", "Z", m.pick(.002, 0.))
    m.box((-.03, .062, .01), (.03, .08, height - .04), GRAPHITE, "metal", m.pick(.004, .002))
    m.box((-.06, .047, height - .07), (.06, .062, height + .04), GRAPHITE, "metal", m.pick(.003, 0.))
    start = mark(m)
    monitor_head(m, sw, sh)
    place(m, start, 0., (0., -.008, height))


def desk_lamp(m: Model, color: str) -> None:
    m.cylinder((0., 0., .012), "Z", .075, .024, color, "paint", m.seg(40, 10), bevel=m.pick(.005, .002))
    m.cylinder((0., 0., .029), "Z", .03, .01, GRAPHITE, "metal", m.seg(24, 8))
    j1, j2, j3 = Vector((0., 0., .05)), Vector((0., .06, .37)), Vector((0., -.2, .4))
    for joint in (j1, j2, j3):
        m.cylinder(joint, "X", .014, .045, GRAPHITE, "metal", m.seg(20, 8), bevel=m.pick(.002, 0.))
        if m.hero:
            m.cylinder(joint + Vector((.026, 0., 0.)), "X", .011, .008, CHARCOAL, "plastic", 24)
    for x in ((-.011, .011) if m.hero else (0.,)):
        offset = Vector((x, 0., 0.))
        m.rod(j1 + offset, j2 + offset, .0045, color, "paint", m.seg(12, 6))
        m.rod(j2 + offset, j3 + offset, .0045, color, "paint", m.seg(12, 6))
    spring(m, j1 + Vector((.024, .012, .04)), j2 + Vector((.024, -.012, -.07)), .006, .0011, 14, CHROME)
    spring(m, j2 + Vector((.024, -.05, .0)), j3 + Vector((.024, .07, .01)), .005, .001, 12, CHROME)
    aim = Vector((0., -.35, -1.)).normalized()
    head = j3 + aim * .06
    m.cylinder(head, -aim, .062, .1, color, "paint", m.seg(32, 10), bevel=m.pick(.003, 0.), top=.026)
    m.cylinder(head + aim * .0495, aim, .052, .002, BULB, "glow", m.seg(28, 8))
    if m.hero:
        m.cylinder(head - aim * .052, -aim, .012, .012, GRAPHITE, "metal", 16)
        m.box((.05, -.012, .022), (.064, .012, .03), CHARCOAL, "plastic", .002)


def mug(m: Model, color: str) -> None:
    if m.hero:
        m.cylinder((0., 0., .003), "Z", .04, .006, color, "plastic", 32, bevel=.0015)
        m.ring(.035, .04, .006, .095, color, "plastic", 32)
        m.cylinder((0., 0., .042), "Z", .0352, .072, "#2b1b12", "plastic", 28)
    else:
        m.cylinder((0., 0., .0475), "Z", .04, .095, color, "plastic", m.seg(32, 8))
        m.cylinder((0., 0., .0948), "Z", .034, .001, "#2b1b12", "plastic", m.seg(28, 8))
    arc = [Vector((.038 + .024 * math.sin(math.pi * k / 6), 0., .078 - .055 * k / 6)) for k in range(7)]
    m.tube(arc, .0055, color, "plastic", m.seg(10, 6))


def pen_pot(m: Model) -> None:
    if m.hero:
        m.cylinder((0., 0., .003), "Z", .034, .006, GRAPHITE, "metal", 32)
        m.ring(.031, .034, .006, .1, GRAPHITE, "metal", 32)
    else:
        m.cylinder((0., 0., .05), "Z", .034, .1, GRAPHITE, "metal", m.seg(32, 8))
    pens = ((-.012, -.008, -.02, -.015, INK), (.01, .006, .025, .012, TEAL_DARK), (.0, .014, .006, .03, WHITE),
            (-.01, .01, -.022, .02, "#c0392b"), (.012, -.012, .02, -.026, GRAPHITE))
    for x, y, dx, dy, color in pens:
        a, b = Vector((x, y, .01)), Vector((x + dx, y + dy, .155))
        m.rod(a, b, .0042, color, "plastic", m.seg(10, 6))
        if m.hero:
            m.cylinder(b + (b - a).normalized() * .006, b - a, .0048, .02, shade(color, .8), "plastic", 10)
            m.block((.0015, .003, .03), Matrix.Translation(b - (b - a).normalized() * .012 + Vector((.005, 0., 0.))) @
                    toward(b - a), CHROME, "metal")


def letter_tray(m: Model, color: str) -> None:
    tw, td, tier = .26, .34, .065
    for k in range(2):
        z = k * tier
        m.box((-tw / 2, -td / 2, z), (tw / 2, td / 2, z + .004), color, "plastic", m.pick(.0015, 0.))
        for sx in (-1., 1.):
            x0, x1 = sorted((sx * tw / 2, sx * (tw / 2 - .004)))
            m.box((x0, -td / 2, z), (x1, td / 2, z + .045), color, "plastic", m.pick(.001, 0.))
        m.box((-tw / 2 + .004, td / 2 - .004, z), (tw / 2 - .004, td / 2, z + .045), color, "plastic")
        m.box((-tw / 2 + .004, -td / 2, z), (tw / 2 - .004, -td / 2 + .004, z + .018), color, "plastic")
        papers(m, 0., .006, z + .004, .02 * (k + 1), 9 if k == 0 else 5, 30 + k)
    for sx in (-1., 1.):
        for sy in (-1., 1.):
            m.box((sx * (tw / 2 - .002) - .004, sy * (td / 2 - .03) - .004, .045),
                  (sx * (tw / 2 - .002) + .004, sy * (td / 2 - .03) + .004, tier), color, "plastic")


def desk_phone(m: Model) -> None:
    m.prism([(-.1, 0.), (.1, 0.), (.1, .055), (-.1, .03)], -.11, .11, CHARCOAL, "plastic", "X", m.pick(.004, 0.))
    slope = math.atan2(.025, .2)

    def on_slope(x: float, y: float, lift: float) -> Matrix:
        return Matrix.Translation((x, y, .0425 + y * .125 + lift)) @ Matrix.Rotation(slope, 4, "X")

    m.block((.05, .2, .028), on_slope(-.075, 0., .02), GRAPHITE, "plastic", m.pick(.01, .006))
    m.block((.08, .04, .002), on_slope(.03, .06, .0005), LCD, "label")
    if not m.hero:
        m.block((.07, .09, .004), on_slope(.03, -.04, .001), "#4a4f54", "plastic")
        return
    for y in (-.085, .085):
        m.block((.056, .05, .012), on_slope(-.075, y, .004), GRAPHITE, "plastic", .004)
    for r in range(4):
        for c in range(3):
            m.block((.018, .015, .006), on_slope(.006 + c * .024, -.08 + r * .022, .003), "#4a4f54", "plastic", .0015)
    for k in range(5):
        m.block((.014, .01, .005), on_slope(.088, -.08 + k * .022, .0025), "#4a4f54", "plastic", .0015)
    m.block((.008, .006, .002), on_slope(.088, .04, .0015), AMBER, "glow")
    spring(m, Vector((-.075, -.095, .045)), Vector((-.106, -.07, .012)), .005, .0012, 14, BLACK)


def laptop(m: Model) -> None:
    lw, ld = .32, .22
    shell = "#9ea4a9"
    m.box((-lw / 2, -ld / 2, 0.), (lw / 2, ld / 2, .015), shell, "metal", m.pick(.005, .003))
    m.box((-.142, -.008, .0148), (.142, .098, .0153), CHARCOAL, "plastic")
    m.box((-.05, -.098, .0148), (.05, -.03, .0153), shade(shell, .9), "metal")
    if m.hero:
        for r in range(5):
            for c in range(13):
                x, y = -.129 + c * .0215, .087 - r * .0198
                m.box((x - .009, y - .008, .0152), (x + .009, y + .008, .0172), CORE, "plastic", .0008, 1)
        m.box((-.07, -.0055 - .008, .0152), (.07, -.0055 + .008, .0172), CORE, "plastic", .0008, 1)
    lid = Matrix.Translation((0., ld / 2, .015)) @ Matrix.Rotation(-1.9, 4, "X")
    m.block((lw, ld, .006), lid @ Matrix.Translation((0., -ld / 2, .003)), shell, "metal", m.pick(.004, 0.))
    m.block((lw - .018, ld - .03, .001), lid @ Matrix.Translation((0., -ld / 2 - .004, -.0003)), GLASS_DARK, "glass")
    if m.hero:
        m.block((.03, .03, .0005), lid @ Matrix.Translation((0., -ld / 2, .0062)), shade(shell, 1.2), "metal")
        m.block((.004, .002, .001), lid @ Matrix.Translation((0., -ld + .007, -.0005)), CORE, "glass")


def office_chair(m: Model, fabric: str, shell: str) -> None:
    hub = .1
    m.cylinder((0., 0., hub), "Z", .045, .055, shell, "plastic", m.seg(28, 8), bevel=m.pick(.006, 0.))
    for k in range(5):
        angle = math.pi / 2 + 2 * math.pi * k / 5
        direction = Vector((math.cos(angle), math.sin(angle), 0.))
        spin = Matrix.Rotation(angle, 4, "Z")
        m.block((.27, .044, .03), Matrix.Translation(direction * .165 + Vector((0., 0., hub - .004))) @ spin, shell,
                "plastic", m.pick(.008, .004))
        if m.hero:
            m.block((.2, .012, .008), Matrix.Translation(direction * .17 + Vector((0., 0., hub + .014))) @ spin,
                    shade(shell, 1.3), "plastic", .002)
        tip = direction * .3
        m.cylinder((tip.x, tip.y, hub - .022), "Z", .016, .014, shell, "plastic", m.seg(16, 6))
        castor(m, tip.x, tip.y, .024, angle + math.pi / 2)
    m.cylinder((0., 0., .205), "Z", .028, .17, BLACK, "plastic", m.seg(20, 8))
    m.cylinder((0., 0., .345), "Z", .014, .11, CHROME, "metal", m.seg(16, 6))
    m.box((-.11, -.12, .395), (.11, .1, .44), CHARCOAL, "metal", m.pick(.006, .003))
    m.box((-.24, -.22, .44), (.24, .24, .46), shell, "plastic", m.pick(.008, .003))
    m.box((-.235, -.215, .458), (.235, .235, .525), fabric, "fabric", m.pick(.03, .02), 6 if m.hero else 1)
    if m.hero:
        for y in (-.07, .08):
            m.box((-.19, y - .002, .5248), (.19, y + .002, .5258), shade(fabric, .78), "fabric")
        for x in (-.07, .07):
            for y in (-.08, .06):
                m.bolt(Vector((x, y, .395)), -UP, size=.7)
    tilt = Matrix.Translation((0., -.245, .58)) @ Matrix.Rotation(.17, 4, "X")
    m.block((.46, .026, .5), tilt @ Matrix.Translation((0., 0., .27)), shell, "plastic", m.pick(.012, .006))
    m.block((.41, .012, .44), tilt @ Matrix.Translation((0., .017, .27)), fabric, "fabric", m.pick(.004, 0.))
    if m.hero:
        for k in range(21):
            m.block((.41, .003, .0022), tilt @ Matrix.Translation((0., .0235, .06 + k * .021)), shade(fabric, .78),
                    "fabric")
        for k in range(13):
            m.block((.0022, .003, .44), tilt @ Matrix.Translation((-.195 + k * .0325, .0238, .27)), shade(fabric, .78),
                    "fabric")
        m.block((.34, .02, .07), tilt @ Matrix.Translation((0., .03, .14)), shell, "plastic", .01)
    spine_a, spine_b = Vector((0., -.11, .42)), Vector((0., -.25, .62))
    m.block(((spine_b - spine_a).length + .04, .06, .028), Matrix.Translation((spine_a + spine_b) / 2) @
            basis(spine_b - spine_a, Vector((0., 1., 0.))), CHARCOAL, "metal", m.pick(.006, .003))
    for sx in (-1., 1.):
        x_in, x_bar, x_post, x_out = sx * .1, sx * .245, sx * .27, sx * .295
        m.box((min(x_in, x_post), -.03, .405), (max(x_in, x_post), .03, .418), CHARCOAL, "metal", m.pick(.003, 0.))
        m.box((min(x_bar, x_post), -.03, .405), (max(x_bar, x_post), .03, .64), CHARCOAL, "metal", m.pick(.004, .002))
        m.box((min(sx * .215, x_out), -.12, .64), (max(sx * .215, x_out), .14, .665), BLACK, "rubber",
              m.pick(.012, .006), 3 if m.hero else 1)
        if m.hero:
            for y in (-.015, .015):
                m.bolt(Vector((sx * .15, y, .405)), -UP, size=.6)
    m.rod((.1, .05, .41), (.21, .07, .4), .005, CHARCOAL, "plastic", m.seg(10, 6))
    m.rod((-.1, -.02, .41), (-.2, -.03, .39), .005, CHARCOAL, "plastic", m.seg(10, 6))
    if m.hero:
        m.sphere((.21, .07, .4), .011, BLACK, "plastic", 12)
        m.sphere((-.2, -.03, .39), .011, BLACK, "plastic", 12)


def carcass(m: Model, cw: float, cd: float, ch: float, body: str, edge: str, castors: bool) -> float:
    hw, hd = cw / 2, cd / 2
    t = .018
    base = .06
    if castors:
        for sx in (-1., 1.):
            for sy in (-1., 1.):
                castor(m, sx * (hw - .045), sy * (hd - .06), .019, 0.)
        m.box((-hw + .012, -hd + .02, .043), (hw - .012, hd - .012, base), CHARCOAL, "plastic")
    else:
        m.box((-hw + .012, -hd + .03, 0.), (hw - .012, hd - .012, base), CHARCOAL, "plastic")
    laminate(m, (-hw, -hd + t, base), (-hw + t, hd, ch - t), body, edge)
    laminate(m, (hw - t, -hd + t, base), (hw, hd, ch - t), body, edge)
    laminate(m, (-hw, -hd, ch - t), (hw, hd, ch), body, edge)
    m.box((-hw + t, hd - .01, base), (hw - t, hd, ch - t), shade(body, .86), "plastic")
    m.box((-hw + t, -hd + t + .004, base), (hw - t, hd - .01, ch - t), CORE, "plastic")
    return base


def pedestal(m: Model, pw: float, pd: float, ph: float, body: str, front: str, edge: str, castors: bool) -> None:
    base = carcass(m, pw, pd, ph, body, edge, castors)
    hw = pw / 2
    s = box_sides(pw, pd, ph)["front"]
    top = ph - .018 - .003
    spans = []
    for size in (.12, .16):
        spans.append((top - size, top))
        top -= size + .004
    spans.append((base + .004, top))
    for z0, z1 in spans:
        side_laminate(m, s, -hw + .002, z0, hw - .002, z1, 0., .018, front, edge)
        bar_handle(m, s, 0., z1 - .032, .128, 0.)
    lock(m, s, hw - .04, spans[0][1] - .03, 0.)


def cupboard_unit(m: Model, cw: float, cd: float, ch: float, body: str, front: str, edge: str) -> None:
    base = carcass(m, cw, cd, ch, body, edge, False)
    hw = cw / 2
    s = box_sides(cw, cd, ch)["front"]
    door = (cw - .004 - .003) / 2
    for k in (0, 1):
        u0 = -hw + .002 + k * (door + .003)
        side_laminate(m, s, u0, base + .004, u0 + door, ch - .021, 0., .018, front, edge)
        bar_handle(m, s, u0 + door - .035 if k == 0 else u0 + .035, ch - .16, .16, 0., vertical=True)
    lock(m, s, .035 + .002, ch - .05, 0.)


def desk_leg(m: Model, x: float, y0: float, y1: float, top: float) -> None:
    steel = GRAPHITE
    m.box((x - .035, y0 + .02, .012), (x + .035, y1 - .02, .05), steel, "paint", m.pick(.005, .002))
    m.box((x - .04, -.03, .05), (x + .04, .03, top - .035), steel, "paint", m.pick(.005, .002))
    m.box((x - .03, y0 + .04, top - .035), (x + .03, y1 - .04, top), steel, "paint", m.pick(.004, .002))
    for y in (y0 + .045, y1 - .045):
        glide(m, x, y)
    if not m.hero:
        return
    for ya, yb in ((y0 + .014, y0 + .02), (y1 - .02, y1 - .014)):
        m.box((x - .034, ya, .013), (x + .034, yb, .049), CHARCOAL, "plastic", .002)
    m.box((x - .03, -.0316, .1), (x + .03, -.0298, top - .06), CHARCOAL, "plastic", .0008, 1)
    m.box((x - .043, -.033, .05), (x + .043, .033, .055), shade(steel, 1.15), "paint", .001, 1)
    m.box((x - .043, -.033, top - .04), (x + .043, .033, top - .035), shade(steel, 1.15), "paint", .001, 1)
    for y in (y0 + .08, 0., y1 - .08):
        m.screw(Vector((x, y, top - .035)), -UP)
    for y in (-.012, .012):
        m.bolt(Vector((x - .04, y, top - .06)), Vector((-1., 0., 0.)), size=.6)
        m.bolt(Vector((x + .04, y, top - .06)), Vector((1., 0., 0.)), size=.6)


def power_strip(m: Model, x: float, y: float, z: float) -> None:
    m.box((x - .16, y - .025, z), (x + .16, y + .025, z + .035), LAMINATE, "plastic", m.pick(.006, 0.))
    if not m.hero:
        return
    for k in range(5):
        cx = x - .12 + k * .055
        m.box((cx - .018, y - .018, z + .0348), (cx + .018, y + .018, z + .0362), WARM_LIGHT, "plastic", .0005, 1)
        for dx in (-.0065, .0065):
            m.cylinder((cx + dx, y, z + .0362), "Z", .0025, .0006, CORE, "plastic", 10)
    m.box((x + .135, y - .01, z + .035), (x + .152, y + .01, z + .039), AMBER, "glow", .001, 1)


def cable_tray(m: Model, x0: float, x1: float, y0: float, y1: float, z0: float, z1: float) -> None:
    color = GRAPHITE
    rail = z1 - .04
    if not m.hero:
        m.box((x0, y0, z0), (x1, y1, z0 + .004), color, "metal")
        m.box((x0, y0, z0), (x1, y0 + .004, rail), color, "metal")
        m.box((x0, y1 - .004, z0), (x1, y1, z1), color, "metal")
        return
    wire = .0022
    for y in (y0, y0 + (y1 - y0) / 3, y0 + 2 * (y1 - y0) / 3, y1):
        m.rod((x0, y, z0), (x1, y, z0), wire, color, "metal", 6)
    for y in (y0, y1):
        for z, r in (((z0 + rail) / 2, wire), (rail, wire * 1.3)):
            m.rod((x0, y, z), (x1, y, z), r, color, "metal", 6)
    count = int((x1 - x0) / .05)
    for k in range(count + 1):
        x = x0 + (x1 - x0) * k / count
        m.rod((x, y0, rail), (x, y0, z0), wire, color, "metal", 6)
        m.rod((x, y0, z0), (x, y1, z0), wire, color, "metal", 6)
        m.rod((x, y1, z0), (x, y1, rail), wire, color, "metal", 6)
    for x in (x0 + .1, (x0 + x1) / 2, x1 - .1):
        m.box((x - .015, y1 - .003, rail), (x + .015, y1, z1 - .003), color, "metal")
        m.box((x - .015, y1 - .03, z1 - .003), (x + .015, y1, z1), color, "metal")
        for dx in (-.008, .008):
            m.screw(Vector((x + dx, y1 - .018, z1 - .003)), -UP)
    for k, (dy, colour) in enumerate(((.03, BLACK), (.06, CHARCOAL), (.1, "#e9e6df"))):
        path = [Vector((x0 + .04 + (x1 - x0 - .08) * i / 9, y0 + dy + .012 * math.sin(i * 1.7 + k), z0 + .006 + .004 * k))
                for i in range(10)]
        m.tube(path, .0035, colour, "plastic", 8)
    power_strip(m, (x0 + x1) / 2 + .12, y1 - .045, z0 + .003)


def desk_workstation(m: Model, w: float, d: float, h: float) -> None:
    hw, hd = w / 2, d / 2
    top, under = .74, .715
    laminate(m, (-hw, -hd, under), (hw, hd, top), LAMINATE, GRAPHITE, worn=True)
    m.solid((-hw, -hd, under), (hw, hd, top))
    grommet(m, hw - .32, hd - .07, top)
    for sx in (-1., 1.):
        start = mark(m)
        desk_leg(m, sx * (hw - .075), -hd, hd, under)
        enclose(m, start)
    start = mark(m)
    m.box((-hw + .115, hd - .085, under - .085), (hw - .115, hd - .055, under - .045), GRAPHITE, "paint",
          m.pick(.004, .002))
    perforated(m, box_sides(w, d, h)["back"], -hw + .115, .3, hw - .115, under - .012, .02, .034, GRAPHITE)
    enclose(m, start)
    start = mark(m)
    cable_tray(m, -hw + .2, hw - .2, .04, hd - .1, under - .115, under)
    enclose(m, start)
    put(m, lambda q: pedestal(q, .42, .55, .58, LAMINATE, LAMINATE, GRAPHITE, True), 0., (hw - .345, -hd + .335, 0.),
        True)
    sw, sh = .62, .36
    put(m, lambda q: monitor_arm(q, .2, h - top - sh / 2 - .01, sw, sh), 0., (-.12, hd - .1, top), True)
    put(m, keyboard, .02, (-.12, -.19, top), True)
    put(m, mouse_set, -.08, (.26, -.18, top), True)
    put(m, lambda q: desk_lamp(q, TEAL), -.93, (.66, .24, top), True)
    put(m, lambda q: letter_tray(q, GRAPHITE), .1, (-.66, .2, top), True)
    put(m, lambda q: paper_pile(q, 16, 7), .2, (-.56, -.17, top), True)
    put(m, lambda q: mug(q, WHITE), .6, (.42, -.02, top), True)
    put(m, pen_pot, 0., (.5, .2, top), True)


def desk_l_shaped(m: Model, w: float, d: float, h: float) -> None:
    hw, hd = w / 2, d / 2
    top, under = .74, .715
    inner = hw - .6
    laminate(m, (-hw, 0., under), (hw, hd, top), OAK, OAK_EDGE, "wood", worn=True)
    laminate(m, (inner, -hd, under), (hw, -.0015, top), OAK, OAK_EDGE, "wood", worn=True)
    m.solid((-hw, 0., under), (hw, hd, top))
    m.solid((inner, -hd, under), (hw, 0., top))
    start = mark(m)
    laminate(m, (-hw, .03, .012), (-hw + .025, hd - .03, under), WARM_GREY, WARM_DARK)
    for y in (.06, hd - .06):
        glide(m, -hw + .0125, y)
    enclose(m, start)
    start = mark(m)
    laminate(m, (inner + .03, -hd, .012), (hw - .03, -hd + .025, under), WARM_GREY, WARM_DARK)
    for x in (inner + .06, hw - .06):
        glide(m, x, -hd + .0125)
    enclose(m, start)
    start = mark(m)
    px, py = hw - .07, hd - .07
    m.cylinder((px, py, .006), "Z", .045, .012, GRAPHITE, "metal", m.seg(32, 10), bevel=m.pick(.003, 0.))
    m.cylinder((px, py, under / 2), "Z", .03, under - .02, GRAPHITE, "paint", m.seg(32, 10))
    m.cylinder((px, py, under - .005), "Z", .05, .01, GRAPHITE, "metal", m.seg(32, 10), bevel=m.pick(.002, 0.))
    if m.hero:
        for k in range(4):
            a = math.pi / 4 + k * math.pi / 2
            m.screw(Vector((px + .038 * math.cos(a), py + .038 * math.sin(a), under - .01)), -UP)
    enclose(m, start)
    sides = box_sides(w, d, h)
    start = mark(m)
    perforated(m, sides["back"], -hw + .14, .3, hw - .025, under - .012, .025, .039, WARM_GREY)
    enclose(m, start)
    start = mark(m)
    perforated(m, sides["right"], -hd + .025, .3, hd - .14, under - .012, .025, .039, WARM_GREY)
    enclose(m, start)
    start = mark(m)
    m.box((inner + .02, -.03, under - .03), (hw - .04, .03, under), GRAPHITE, "paint", m.pick(.003, .002))
    if m.hero:
        for x in (inner + .08, (inner + hw) / 2, hw - .1):
            for y in (-.018, .018):
                m.screw(Vector((x, y, under - .03)), -UP)
    enclose(m, start)
    put(m, lambda q: pedestal(q, .42, .55, .6, WARM_LIGHT, OAK, OAK_EDGE, True), -math.pi / 2, (.575, -.53, 0.), True)
    put(m, lambda q: office_chair(q, TEAL_DARK, CHARCOAL), -.3, (-.15, -.43, 0.), True)
    sw, sh = .62, .36
    put(m, lambda q: monitor_arm(q, .22, h - top - sh / 2 - .01, sw, sh), 0., (-.25, hd - .1, top), True)
    put(m, keyboard, -.03, (-.25, .2, top), True)
    put(m, mouse_set, .1, (.12, .2, top), True)
    put(m, laptop, -math.pi / 2 + .18, (.6, -.3, top), True)
    put(m, desk_phone, -.69, (.62, .52, top), True)
    put(m, lambda q: letter_tray(q, WARM_DARK), -.08, (-.71, .58, top), True)
    put(m, lambda q: paper_pile(q, 12, 11), math.pi / 2 + .1, (.62, -.66, top), True)
    put(m, lambda q: mug(q, TEAL), 2.2, (.28, .55, top), True)


def visitor_book(m: Model) -> None:
    m.box((-.155, -.11, 0.), (.155, .11, .004), WALNUT, "fabric", m.pick(.0015, 0.))
    for sx in (-1., 1.):
        x0, x1 = sorted((sx * .002, sx * .148))
        m.box((x0, -.104, .004), (x1, .104, .014), PAPER, "label", m.pick(.002, 0.))
        if m.hero:
            rng = random.Random(int(sx * 5) + 9)
            for k in range(12):
                length = rng.uniform(.05, .12)
                xs = min(x0, x1) + .012
                m.box((xs, .085 - k * .015, .014), (xs + length, .087 - k * .015, .0143), INK, "label")
    m.rod((.03, -.06, .016), (.12, .02, .016), .004, INK, "plastic", m.seg(10, 6))


def service_bell(m: Model) -> None:
    m.cylinder((0., 0., .006), "Z", .04, .012, GRAPHITE, "metal", m.seg(32, 10), bevel=m.pick(.002, 0.))
    dome(m, Vector((0., 0., .012)), .034, .034, .02, CHROME, "metal", m.seg(28, 8))
    m.cylinder((0., 0., .034), "Z", .006, .008, CHROME, "metal", m.seg(16, 6))


def desk_reception(m: Model, w: float, d: float, h: float) -> None:
    hw, hd = w / 2, d / 2
    work, raised, gable = .745, -.12, .03
    ledge = h - .04
    front = box_sides(w, d, h)["front"]
    m.box((-hw + gable, -hd + .045, 0.), (hw - gable, raised - .02, ledge - .04), CORE, "plastic")
    for sx in (-1., 1.):
        x0, x1 = sorted((sx * hw, sx * (hw - gable)))
        laminate(m, (x0, -hd, 0.), (x1, raised, ledge - .04), LAMINATE, LAMINATE_EDGE, worn=True)
        laminate(m, (x0, raised, 0.), (x1, hd, work), LAMINATE, LAMINATE_EDGE, worn=True)
    panel = (w - 2 * gable - 2 * .006) / 3
    for k in range(3):
        u0 = -hw + gable + k * (panel + .006)
        side_laminate(m, front, u0, .1, u0 + panel, ledge - .044, .025, .043, SLATE_PANEL, SLATE_EDGE)
    m.plate(front, -hw + gable, .86, hw - gable, .89, .019, .025, TEAL, "paint", m.pick(.002, 0.))
    m.plate(front, -hw + gable, 0., hw - gable, .1, .034, .04, ZINC, "metal", m.pick(.002, 0.))
    if m.hero:
        count = 10
        for k in range(count):
            u = -hw + gable + .06 + k * (w - 2 * gable - .12) / (count - 1)
            for v in (.02, .08):
                m.screw(front.at(u, v, .034), front.n)
        for k in range(3):
            u = -hw + gable + (k + .5) * (panel + .006)
            m.label_plate(front, u - .05, .14, u + .05, .17, .025 - .0015, ZINC, INK, 1, "rivet", k)
    laminate(m, (-hw, -hd, ledge - .04), (hw, raised, ledge), OAK, OAK_EDGE, "wood", worn=True)
    laminate(m, (-hw + gable, raised - .02, work), (hw - gable, raised, ledge - .04), LAMINATE, LAMINATE_EDGE)
    laminate(m, (-hw + gable, raised, work - .025), (hw - gable, hd, work), LAMINATE, GRAPHITE, worn=True)
    m.box((-hw + gable, hd - .04, 0.), (hw - gable, hd - .035, .06), CHARCOAL, "plastic")
    face = hd - .033
    for sx in (-1., 1.):
        put(m, lambda q: pedestal(q, .45, .5, work - .027, LAMINATE, LAMINATE, GRAPHITE, False), math.pi,
            (sx * (hw - gable - .23), face - .25, 0.))
    cw = w - 2 * gable - 2 * .47
    put(m, lambda q: cupboard_unit(q, cw, .5, work - .027, LAMINATE, LAMINATE, GRAPHITE), math.pi, (0., face - .25, 0.))
    put(m, visitor_book, .08, (-.45, -hd + .17, ledge))
    put(m, service_bell, 0., (.62, -hd + .16, ledge))
    put(m, lambda q: monitor_stand(q, .53, .3, .19), math.pi, (-.3, .02, work))
    put(m, keyboard, math.pi, (-.3, .26, work))
    put(m, mouse_set, math.pi + .1, (.05, .26, work))
    put(m, desk_phone, math.pi - .3, (.42, .12, work))
    put(m, lambda q: letter_tray(q, GRAPHITE), math.pi, (.78, .18, work))
    put(m, lambda q: paper_pile(q, 10, 21), math.pi - .25, (-.76, .22, work))
    put(m, lambda q: mug(q, TEAL), 1.2, (.26, .32, work))
    put(m, pen_pot, 0., (-.7, -.04, work))


def lying_files(m: Model) -> None:
    for k, color in enumerate((BINDERS[0], BINDERS[1])):
        start = mark(m)
        box_file(m, 0., .075, -.13, 0., .33, .26, color, 40 + k)
        transform(m, start, Matrix.Translation((-.165 + k * .012, 0., .075 * (k + 1))) @ Matrix.Rotation(.5 * math.pi, 4, "Y"))
    papers(m, -.005, .0, .15, .06, 8, 44)


def cabinet_office_filing(m: Model, w: float, d: float, h: float, body_height: float = 1.32) -> None:
    hw, hd = w / 2, d / 2
    body = WARM_LIGHT
    put(m, lambda q: table_plant(q, h - body_height), 0., (.085, .15, body_height))
    put(m, lying_files, -.04, (-.03, -.13, body_height))
    h = body_height
    sides = box_sides(w, d, h)
    front = sides["front"]
    plinth, skin, recess = .06, .014, .016
    m.box((-hw + .008, -hd + .034, 0.), (hw - .008, hd - .008, plinth), CHARCOAL, "paint")
    m.box((-hw + skin, -hd + recess + .016, plinth), (hw - skin, hd - skin, h - .024), CORE, "paint")
    for sx in (-1., 1.):
        x0, x1 = sorted((sx * (hw - .004), sx * (hw - skin)))
        steel(m, (x0, -hd + recess, .006), (x1, hd - .004, h - .022), body, 3)
    steel(m, (-hw + .001, -hd + recess - .004, h - .024), (hw - .001, hd - .001, h - .001), body, 2)
    steel(m, (-hw + skin, hd - skin, plinth), (hw - skin, hd - .004, h - .024), shade(body, .9), 2)
    gap = .006
    top = h - .03
    tall = (top - plinth - .004 - 3 * gap) / 4
    labels = ("A-C", "D-F", "H-L", "P-U")
    for k in range(4):
        z1 = top - k * (tall + gap)
        z0 = z1 - tall
        a, b = front.at(-hw + .004, z0, recess), front.at(hw - .004, z1, recess + .018)
        steel(m, corner_lo(a, b), corner_hi(a, b), body, 1)
        pull = z0 + tall * .58
        drawer_pull(m, front, 0., pull, .15, recess)
        label_holder(m, front, 0., pull + .052, .11, .042, recess, labels[k])
        if m.hero:
            for v in (z0 + .005, z1 - .005):
                m.cylinder(front.at(0., v, recess - .001), front.u, .004, w - .024, body, "paint", 20)
    lock(m, front, hw - .05, top - .03, recess, key=True)
    if not m.hero:
        return
    m.label_plate(front, -hw + .03, top - .06, -hw + .11, top - .02, recess - .0015, HAZARD_LABEL, INK, 2, "rivet", 3)
    for name in ("left", "right"):
        s = sides[name]
        m.plate(s, -hd + recess + .05, .1, hd - .05, h - .08, .002, .004, shade(body, 1.03), "paint", .0015)
        for v in (.03, h * .5, h - .05):
            for u in (-hd + recess + .02, hd - .02):
                m.rivet(s.at(u, v, .0045), s.n)
    back = sides["back"]
    for u in (-hw + .04, 0., hw - .04):
        for k in range(6):
            m.screw(back.at(u, plinth + .05 + k * (h - plinth - .12) / 5, .004), back.n)
    m.label_plate(back, -.12, h - .3, .12, h - .18, .004 - .0015, WHITE, INK, 4, "staple", 8)



def cabinet_office_cupboard(m: Model, w: float, d: float, h: float) -> None:
    hw, hd = w / 2, d / 2
    body = SLATE_STEEL
    boxes = .27
    ch = h - boxes
    sides = box_sides(w, d, h)
    front = sides["front"]
    plinth, recess = .07, .025
    m.box((-hw + .01, -hd + .03, 0.), (hw - .01, hd - .01, plinth), CHARCOAL, "paint")
    m.box((-hw + .014, -hd + recess + .02, plinth), (hw - .014, hd - .014, ch - .03), CORE, "paint")
    for sx in (-1., 1.):
        x0, x1 = sorted((sx * (hw - .002), sx * (hw - .014)))
        steel(m, (x0, -hd + recess, .004), (x1, hd - .002, ch - .028), body, 3)
    steel(m, (-hw + .001, -hd + recess - .006, ch - .03), (hw - .001, hd - .001, ch - .001), body, 2)
    steel(m, (-hw + .014, hd - .014, plinth), (hw - .014, hd - .002, ch - .03), shade(body, .9), 2)
    v0, v1 = plinth + .006, ch - .036
    for k, (u0, u1) in enumerate(((-hw + .004, -.002), (.002, hw - .004))):
        a, b = front.at(u0, v0, recess), front.at(u1, v1, recess + .018)
        steel(m, corner_lo(a, b), corner_hi(a, b), body, 3)
        lu0, lu1 = (u0 + u1) / 2 - .13, (u0 + u1) / 2 + .13
        for b0, b1 in ((v0 + .08, v0 + .26), (v1 - .26, v1 - .08)):
            m.louvres(front, lu0, b0, lu1, b1, recess - .012, 7, shade(body, 1.08), "#2b3a44")
        hinge_u = u0 + .032 if k == 0 else u1 - .032
        for v in (v0 + .12, (v0 + v1) / 2, v1 - .12):
            m.hinge(front, hinge_u, v - .05, v + .05, recess - .002, ZINC)
    m.plate(front, .012, 1.0, .05, 1.2, recess - .004, recess, CHROME, "metal", m.pick(.002, 0.))
    m.plate(front, .018, 1.03, .044, 1.15, recess - .016, recess - .004, CHROME, "metal", m.pick(.003, 0.))
    lock(m, front, .031, 1.18, recess - .004)
    label_holder(m, front, -hw / 2, v1 - .34, .12, .045, recess, "01")
    put(m, lambda q: archive_box(q, -.46, -.12, -.17, 0., boxes - .005, .34, 2024), 0., (0., 0., ch))
    put(m, lambda q: archive_box(q, -.1, .24, -.17, 0., boxes - .005, .34, 2025), 0., (0., 0., ch))
    if not m.hero:
        return
    notice = facing(-hd + recess)
    m.plate(notice, .14, .95, .35, 1.25, -.0004, 0., PAPER, "label")
    text_lines(m, notice, .16, .33, 1.0, 1.21, -.0004, 10, random.Random(51))
    for u in (.15, .34):
        m.plate(notice, u - .016, 1.235, u + .016, 1.26, -.0007, -.0004, "#e9e4c8", "label")


def binder(m: Model, x0: float, x1: float, y: float, z0: float, z1: float, depth: float, color: str,
           seed: int) -> None:
    m.box((x0, y, z0), (x1, y + depth, z1), color, "plastic", m.pick(.002, 0.))
    s = facing(y)
    u = (x0 + x1) / 2
    tall = z1 - z0
    m.plate(s, x0 + .007, z0 + tall * .5, x1 - .007, z0 + tall * .82, -.0008, 0., WHITE, "label")
    if not m.hero:
        return
    rng = random.Random(seed)
    text_lines(m, s, x0 + .011, x1 - .011, z0 + tall * .55, z0 + tall * .78, -.0008, 4, rng)
    for v in (z0 + tall * .49, z0 + tall * .82):
        m.plate(s, x0 + .005, v - .0015, x1 - .005, v + .0015, -.0012, 0., shade(color, .78), "plastic")
    m.cylinder(s.at(u, z0 + .05, -.0003), s.n, .0115, .0006, CORE, "plastic", 20)
    ring_face(m, s, u, z0 + .05, -.0006, .0115, .0155, .0012, ZINC, "metal", 20)
    m.plate(s, x0, z0, x1, z0 + .005, -.0009, 0., ZINC, "metal")


def box_file(m: Model, x0: float, x1: float, y: float, z0: float, z1: float, depth: float, color: str,
             seed: int) -> None:
    m.box((x0, y, z0), (x1, y + depth, z1), color, "cardboard", m.pick(.002, 0.))
    s = facing(y)
    u = (x0 + x1) / 2
    tall = z1 - z0
    m.plate(s, u - .025, z0 + tall * .58, u + .025, z0 + tall * .85, -.0008, 0., WHITE, "label")
    if not m.hero:
        return
    text_lines(m, s, u - .02, u + .02, z0 + tall * .62, z0 + tall * .82, -.0008, 5, random.Random(seed))
    m.cylinder(s.at(u, z0 + .06, -.0003), s.n, .011, .0006, CORE, "plastic", 20)
    ring_face(m, s, u, z0 + .06, -.0006, .011, .015, .0014, CHROME, "metal", 20)
    for a, b in ((x0, x0 + .012), (x1 - .012, x1)):
        m.plate(s, a, z0, b, z0 + .012, -.0008, 0., ZINC, "metal")
        m.plate(s, a, z1 - .012, b, z1, -.0008, 0., ZINC, "metal")


def archive_box(m: Model, x0: float, x1: float, y: float, z0: float, z1: float, depth: float, year: int) -> None:
    m.box((x0 + .002, y + .003, z0), (x1 - .002, y + depth, z1 - .025), CARTON, "cardboard", m.pick(.002, 0.))
    m.box((x0, y, z1 - .032), (x1, y + depth + .003, z1), shade(CARTON, 1.06), "cardboard", m.pick(.002, 0.))
    s = facing(y + .003)
    u = (x0 + x1) / 2
    m.face_prism(s, rounded(u, z1 - .07, .075, .024, .012, corners(m, 5)), -.0004, 0., CORE, "cardboard")
    m.plate(s, u - .075, z0 + .04, u + .075, z0 + .11, -.0006, 0., WHITE, "label")
    if not m.hero:
        return
    m.digits(s, u - .044, z0 + .06, str(year), .026, -.0006, INK)
    m.plate(s, u - .065, z0 + .1, u + .065, z0 + .104, -.0009, -.0006, TEAL_DARK, "label")
    lid = facing(y)
    m.plate(lid, x0 + .01, z1 - .026, x1 - .01, z1 - .022, -.0005, 0., shade(CARTON, .8), "cardboard")


def book(m: Model, x0: float, x1: float, y: float, z0: float, z1: float, depth: float, color: str) -> None:
    if not m.hero:
        m.box((x0, y, z0), (x1, y + depth, z1), color, "fabric")
        return
    m.box((x0 + .002, y + .002, z0 + .003), (x1 - .002, y + depth - .003, z1 - .003), PAPER_WARM, "label")
    m.box((x0, y, z0), (x0 + .002, y + depth, z1), color, "fabric", .0005, 1)
    m.box((x1 - .002, y, z0), (x1, y + depth, z1), color, "fabric", .0005, 1)
    m.box((x0, y, z0), (x1, y + .003, z1), color, "fabric", .0008, 1)
    s = facing(y)
    for v in (z1 - .03, z0 + .02):
        m.plate(s, x0 + .001, v, x1 - .001, v + .004, -.0004, 0., BRASS, "label")
    m.plate(s, x0 + .004, z0 + (z1 - z0) * .45, x1 - .004, z0 + (z1 - z0) * .7, -.0003, 0., shade(color, 1.35), "label")


def magazine_file(m: Model, x0: float, x1: float, y: float, z0: float, z1: float, depth: float, color: str) -> None:
    cut = z0 + (z1 - z0) * .45
    m.prism([(y, z0), (y + depth, z0), (y + depth, z1), (y + depth * .45, z1), (y, cut)], x0, x1, color, "plastic",
            "X", m.pick(.0015, 0.))
    if m.hero:
        s = facing(y)
        m.plate(s, x0 + .012, z0 + .03, x1 - .012, z0 + .09, -.0006, 0., WHITE, "label")
        text_lines(m, s, x0 + .016, x1 - .016, z0 + .04, z0 + .08, -.0006, 3, random.Random(int(x0 * 1000) + 3))


def shelf_row(m: Model, kind: str, x0: float, x1: float, y: float, z0: float, height: float,
              rng: random.Random) -> None:
    x = x0
    k = 0
    while x1 - x > .012:
        if kind == "archive":
            width = (x1 - x0 - .004) / 3
        elif kind == "binders":
            width = rng.choice((.052, .078, .078))
        elif kind == "boxfiles":
            width = .076
        else:
            width = .08 if k % 9 == 8 else rng.uniform(.022, .045)
        right = min(x1, x + width)
        if x1 - right < .025:
            right = x1
        color = rng.choice(BINDERS)
        tone = rng.choice(BOOKS)
        lift = rng.uniform(.0, 1.)
        seed = k * 7919 + int((x - x0) * 1000)
        if kind == "archive":
            archive_box(m, x, right, y, z0, z0 + min(.27, height - .04), .32, 2019 + k)
        elif kind == "binders":
            binder(m, x, right, y, z0, z0 + min(.318, height - .025), .285, color, seed)
        elif kind == "boxfiles":
            box_file(m, x, right, y, z0, z0 + min(.33, height - .02), .26, color, seed)
        elif k % 9 == 8:
            magazine_file(m, x, right, y, z0, z0 + min(.3, height - .03), .24, color)
        else:
            book(m, x, right, y, z0, z0 + .19 + .08 * lift, .17 + .06 * lift, tone)
        x = right + .0015
        k += 1


def cabinet_office_bookcase(m: Model, w: float, d: float, h: float) -> None:
    hw, hd = w / 2, d / 2
    t, plinth = .02, .07
    rng = random.Random(7310)
    m.box((-hw + t, -hd + .025, 0.), (hw - t, hd - .01, plinth), OAK_DARK, "wood")
    m.box((-hw + t, -hd + .04, plinth), (hw - t, hd - .008, h - t), "#1d1a17", "wood")
    for sx in (-1., 1.):
        x0, x1 = sorted((sx * hw, sx * (hw - t)))
        laminate(m, (x0, -hd, 0.), (x1, hd, h - t), OAK, OAK_EDGE, "wood", worn=True)
    laminate(m, (-hw, -hd, h - t), (hw, hd, h), OAK, OAK_EDGE, "wood", worn=True)
    m.box((-hw + t, hd - .011, plinth), (hw - t, hd - .003, h - t), shade(OAK, .78), "wood")
    bays = 5
    bay = (h - t - plinth - bays * t) / bays
    kinds = ("archive", "binders", "books", "binders", "boxfiles")
    for k in range(bays):
        z = plinth + k * (bay + t)
        laminate(m, (-hw + t, -hd + .002, z), (hw - t, hd - .008, z + t), OAK, OAK_EDGE, "wood", worn=True)
        if m.hero and k > 0:
            for x in (-hw + t + .006, hw - t - .006):
                for y in (-hd + .04, hd - .05):
                    m.cylinder((x, y, z - .003), "X", .003, .012, ZINC, "metal", 8)
        shelf_row(m, kinds[k], -hw + t + .004, hw - t - .004, -hd + .014, z + t, bay, rng)
    if m.hero:
        back = box_sides(w, d, h)["back"]
        for u in (-hw + .05, 0., hw - .05):
            for k in range(7):
                m.screw(back.at(u, plinth + .05 + k * (h - plinth - .12) / 6, .003), back.n)


def table_plant(m: Model, top: float) -> None:
    m.cylinder((0., 0., .06), "Z", .065, .12, CERAMIC, "plastic", m.seg(36, 10), bevel=m.pick(.004, 0.), top=.075)
    m.cylinder((0., 0., .118), "Z", .068, .006, SOIL, "concrete", m.seg(32, 8))
    m.lumpy((-.075, -.075, .11), (.075, .075, min(.2, top - .002)), LEAVES[2], "foliage", 9 if m.hero else 3, .02, 5,
            top=.9)
    rng = random.Random(615)
    limit = ((-.14, -.14, 0.), (.14, .14, top))
    for k in range(18):
        heading = 2 * math.pi * k / 18 + rng.uniform(-.2, .2)
        args = (rng.uniform(.5, 1.2), rng.uniform(.1, .16), rng.uniform(.025, .035), rng.uniform(.8, 1.4))
        if m.hero or k % 3 == 0:
            leaf(m, Vector((0., 0., .13)), heading, *args, LEAVES[k % len(LEAVES)], 7 if m.hero else 2, limit)


def vents(m: Model, side: Side, u0: float, v0: float, u1: float, v1: float, depth: float) -> None:
    if not m.hero:
        return
    pitch, rise, length, gap = .026, .009, .02, .0032
    cols, rows = int((u1 - u0) / pitch), int((v1 - v0) / rise)
    for j in range(rows):
        v = v0 + (j + .5) * rise
        for i in range(cols - j % 2):
            u = u0 + (i + .5 + .5 * (j % 2)) * pitch
            m.plate(side, u - length / 2, v - gap / 2, u + length / 2, v + gap / 2, depth - .0004, depth + .0004, CORE,
                    "plastic")


def fan_grille(m: Model, side: Side, u: float, v: float, depth: float) -> None:
    m.cylinder(side.at(u, v, depth - .0003), side.n, .068, .0008, CORE, "plastic", m.seg(40, 10))
    if not m.hero:
        return
    for r in (.024, .04, .056, .068):
        ring_face(m, side, u, v, depth - .0008, r - .0035, r, .0016, MACHINE_TRAY, "plastic", 40)
    for k in range(4):
        angle = math.pi / 4 + k * math.pi / 2
        a, b = .008 * math.cos(angle), .068 * math.cos(angle)
        c, e = .008 * math.sin(angle), .068 * math.sin(angle)
        m.face_prism(side, [(u + a - .002 * math.sin(angle), v + c + .002 * math.cos(angle)),
                            (u + b - .002 * math.sin(angle), v + e + .002 * math.cos(angle)),
                            (u + b + .002 * math.sin(angle), v + e - .002 * math.cos(angle)),
                            (u + a + .002 * math.sin(angle), v + c - .002 * math.cos(angle))],
                     depth - .0024, depth - .0008, MACHINE_TRAY, "plastic")
    m.cylinder(side.at(u, v, depth - .0016), side.n, .012, .0024, MACHINE_TRAY, "plastic", 32)
    for du in (-.075, .075):
        for dv in (-.075, .075):
            m.screw(side.at(u + du, v + dv, depth), side.n)


def tray_dial(m: Model, side: Side, u: float, v: float, depth: float) -> None:
    if not m.hero:
        return
    m.cylinder(side.at(u, v, depth - .0015), side.n, .013, .003, MACHINE, "plastic", 32, bevel=.0008)
    frame = Matrix((side.u, side.v, side.n)).transposed().to_4x4()
    m.block((.018, .003, .0012), Matrix.Translation(side.at(u, v, depth - .0035)) @ frame, GRAPHITE, "plastic")
    for k in range(10):
        angle = math.pi * (.15 + .07 * k)
        m.plate(side, u + .018 * math.cos(angle) - .0008, v + .018 * math.sin(angle) - .0008,
                u + .018 * math.cos(angle) + .0008, v + .018 * math.sin(angle) + .0008, depth - .0004, depth, INK,
                "label")


def control_panel(m: Model, center: Vector) -> None:
    panel = Matrix.Translation(center) @ Matrix.Rotation(.5, 4, "X")
    normal = panel.to_3x3() @ UP
    m.block((.3, .11, .025), panel, GRAPHITE, "plastic", m.pick(.006, .003))
    m.block((.14, .085, .002), panel @ Matrix.Translation((-.06, .005, .0125)), BLACK, "plastic")
    m.block((.128, .074, .002), panel @ Matrix.Translation((-.06, .005, .0135)), SCREEN, "glow")
    if not m.hero:
        m.block((.07, .07, .003), panel @ Matrix.Translation((.07, .0, .0125)), CHARCOAL, "plastic")
        return
    for r in range(4):
        for c in range(3):
            m.block((.014, .012, .004), panel @ Matrix.Translation((.045 + c * .019, .03 - r * .017, .0135)), CHARCOAL,
                    "plastic", .0012)
    m.cylinder(panel @ Vector((.122, -.022, .0135)), normal, .012, .006, TEAL, "plastic", 24, bevel=.001)
    m.cylinder(panel @ Vector((.122, .022, .0135)), normal, .008, .005, AMBER, "plastic", 20, bevel=.001)
    for k in range(3):
        m.block((.004, .004, .002), panel @ Matrix.Translation((-.12 + k * .012, -.047, .0128)),
                (GLOW, AMBER, GLOW)[k], "glow")
    m.block((.04, .03, .001), panel @ Matrix.Translation((.122, .0, .0128)), CHARCOAL, "plastic")
    for k in range(4):
        m.block((.022, .01, .003), panel @ Matrix.Translation((-.105 + k * .03, -.047, .0135)), CHARCOAL, "plastic",
                .001)


def printer_copier(m: Model, w: float, d: float, h: float) -> None:
    hw, hd = w / 2, d / 2
    sides = box_sides(w, d, h)
    front, left, right, back = sides["front"], sides["left"], sides["right"], sides["back"]
    deck, scan, feeder, skin = .86, .955, h - .115, .011
    if m.hero:
        # Intake slots on the left and right service doors, and their fasteners.
        for side in (left, right):
            for z in (.18, .6):
                for bank in range(4):
                    u = -.25 + bank * .13
                    for row in range(18):
                        v = z + row * .009
                        m.plate(side, u, v, u + .109, v + .005, .008, .012, CHARCOAL, "plastic", .001)
                    for v in (z - .014, z + .17):
                        for x in (u + .01, u + .099):
                            m.bolt(side.at(x, v, skin), side.n, size=.65)
    m.box((-hw + .02, -hd + .03, 0.), (hw - .02, hd - .02, .07), CHARCOAL, "plastic")
    m.box((-hw + .02, -hd + .02, .07), (hw - .02, hd - .02, deck), CORE, "plastic")
    for sx in (-1., 1.):
        x0, x1 = sorted((sx * (hw - skin), sx * (hw - skin - .014)))
        m.box((x0, -hd + .022, .07), (x1, hd - skin, deck), MACHINE, "plastic", m.pick(.006, .002), corners(m, 5))
    m.box((-hw + skin + .014, hd - skin - .014, .07), (hw - skin - .014, hd - skin, deck), MACHINE, "plastic",
          m.pick(.006, .002), corners(m, 5))
    trays = ((.075, .245, "4"), (.25, .42, "3"), (.43, .525, "2"), (.53, .625, "1"))
    for z0, z1, label in trays:
        m.plate(front, -hw + .006, z0, hw - .006, z1, skin, skin + .02, MACHINE_TRAY, "plastic", m.pick(.005, .002))
        tray_dial(m, front, -hw + .1, z0 + .042, skin)
        m.plate(front, -.09, z1 - .03, .09, z1 - .008, skin - .0005, skin + .001, CORE, "plastic")
        if m.hero:
            m.cylinder(front.at(0., z1 - .03, skin - .0025), front.u, .0022, .18, MACHINE_TRAY, "plastic", 12)
            m.plate(front, hw - .07, z0 + .015, hw - .045, z1 - .045, skin - .0005, skin + .001, BLACK, "plastic")
            for k in range(4):
                v = z0 + .02 + k * (z1 - z0 - .07) / 4
                m.plate(front, hw - .066, v, hw - .049, v + .004, skin - .001, skin - .0005, WHITE, "label")
            m.plate(front, -hw + .03, z1 - .052, -hw + .06, z1 - .022, skin - .0005, skin, WHITE, "label")
            m.digits(front, -hw + .038, z1 - .048, label, .022, skin - .0005, INK)
    m.plate(front, -hw + .006, .63, hw - .006, deck - .003, skin, skin + .02, MACHINE, "plastic", m.pick(.006, .002))
    m.plate(front, -hw + .006, .7, hw - .006, .712, skin - .0005, skin, TEAL, "plastic")
    m.plate(front, -.12, deck - .045, .12, deck - .02, skin - .0005, skin + .001, CORE, "plastic")
    if m.hero:
        for u in (-.06, .1):
            m.plate(front, u - .0008, .632, u + .0008, .695, skin - .0003, skin, CORE, "plastic")
        m.label_plate(front, .14, .735, .27, .775, skin - .0015, GRAPHITE, WHITE, 1, "rivet", 5)
        m.digits(front, -.26, .74, "C-530", .022, skin - .0005, GRAPHITE)
        m.label_plate(front, -.26, .64, -.14, .685, skin - .0015, HAZARD_LABEL, INK, 2, "rivet", 6)
    m.box((hw - .14, -hd + .005, deck), (hw - .012, hd - .012, scan), MACHINE, "plastic", m.pick(.004, .002))
    m.box((-hw + .012, hd - .1, deck), (hw - .14, hd - .012, scan), MACHINE_TRAY, "plastic")
    m.box((-hw + .03, -hd + .06, deck), (hw - .15, hd - .1, deck + .008), shade(MACHINE, .9), "plastic",
          m.pick(.002, 0.))
    papers(m, -.07, .0, deck + .008, math.pi / 2, 22, 61)
    m.box((-hw + .005, -hd + .03, scan), (hw - .005, hd - .005, feeder), MACHINE, "plastic", m.pick(.008, .003),
          corners(m, 5))
    m.box((-hw + .01, -hd + .04, feeder), (hw - .01, hd - .01, feeder + .045), MACHINE, "plastic", m.pick(.008, .003),
          corners(m, 5))
    m.box((-hw + .13, -hd + .07, feeder + .045), (hw - .03, hd - .05, feeder + .052), MACHINE_TRAY, "plastic",
          m.pick(.003, 0.))
    papers(m, .045, .0, feeder + .052, 0., 12, 62)
    m.box((-hw + .01, -hd + .04, feeder + .045), (-hw + .125, hd - .01, h - .004), GRAPHITE, "plastic",
          m.pick(.008, .003))
    for x in (-.075, .165):
        m.box((x - .003, -.14, feeder + .052), (x + .003, .14, feeder + .085), shade(MACHINE, .85), "plastic",
              m.pick(.001, 0.))
    control_panel(m, Vector((hw - .17, -hd + .062, scan + .045)))
    m.box((hw - .3, -hd + .03, scan + .005), (hw - .04, -hd + .07, scan + .03), GRAPHITE, "plastic")
    m.louvres(left, -.2, .22, .2, .52, .006, 12, MACHINE, "#2b3036")
    m.louvres(back, -.2, .62, .2, .82, .006, 8, MACHINE, "#2b3036")
    vents(m, left, -.28, .58, .28, .82, skin)
    vents(m, right, -.28, .2, .28, .6, skin)
    vents(m, back, -.26, .3, .02, .58, skin)
    fan_grille(m, back, .17, .44, skin)
    m.plate(right, -.2, .66, .2, .82, skin - .003, skin, MACHINE_TRAY, "plastic", m.pick(.004, 0.))
    m.plate(right, -.06, .78, .06, .8, skin - .0035, skin - .003, CORE, "plastic")
    m.plate(back, .1, .2, .18, .28, skin - .002, skin, CORE, "plastic")
    m.tube([back.at(.14, .23, skin + .002), back.at(.14, .23, skin + .0005), back.at(.14, .1, skin + .0005),
            back.at(.1, .01, skin + .0005)], .005, BLACK, "rubber", m.seg(10, 6))
    if m.hero:
        m.plate(right, .1, .42, .14, .44, skin - .001, skin, CORE, "plastic")
        m.cylinder((-hw + .068, -hd + .06, h - .004), "Z", .012, .004, TEAL, "plastic", 20)
        for k in range(6):
            m.plate(back, -.25 + k * .1, .1, -.21 + k * .1, .14, skin - .001, skin, CORE, "plastic")
        for u in (-.25, .25):
            for v in (.12, .75):
                m.screw(back.at(u, v, skin), back.n)


def planter_trough(m: Model, w: float, d: float, h: float) -> None:
    hw, hd = w / 2, d / 2
    rim = .56
    m.box((-hw + .02, -hd + .02, 0.), (hw - .02, hd - .02, .04), CHARCOAL, "paint")
    m.box((-hw + .024, -hd + .024, .04), (hw - .024, hd - .024, rim - .03), "#2a2420", "wood")
    sides = box_sides(w, d, h)
    rows, gap = 6, .008
    slat = (rim - .03 - .045 - (rows - 1) * gap) / rows
    for name in ("front", "back", "left", "right"):
        s = sides[name]
        span = s.half - .03
        for k in range(rows):
            v0 = .045 + k * (slat + gap)
            m.side_board(s, -span, v0, span, v0 + slat, .004, .026, OAK)
            if m.hero:
                for u in (-span + .03, 0., span - .03):
                    m.screw(s.at(u, v0 + slat / 2, .004), s.n, NAIL_DARK)
    for sx in (-1., 1.):
        for sy in (-1., 1.):
            x0, x1 = sorted((sx * hw, sx * (hw - .045)))
            y0, y1 = sorted((sy * (hd - .0025), sy * (hd - .0065)))
            m.box((x0, y0, .04), (x1, y1, rim - .03), ALLOY, "paint", m.pick(.001, 0.))
            x2, x3 = sorted((sx * (hw - .0025), sx * (hw - .0065)))
            y2, y3 = sorted((sy * hd, sy * (hd - .045)))
            m.box((x2, y2, .04), (x3, y3, rim - .03), ALLOY, "paint", m.pick(.001, 0.))
            if m.hero:
                for k in range(5):
                    z = .08 + k * (rim - .15) / 4
                    m.screw(Vector((sx * (hw - .024), sy * (hd - .0025), z)), Vector((0., sy, 0.)), NAIL_DARK)
                    m.screw(Vector((sx * (hw - .0025), sy * (hd - .024), z)), Vector((sx, 0., 0.)), NAIL_DARK)
    m.board((-hw + .002, -hd + .002, rim - .03), (hw - .002, -hd + .062, rim), OAK_EDGE)
    m.board((-hw + .002, hd - .062, rim - .03), (hw - .002, hd - .002, rim), OAK_EDGE)
    m.board((-hw + .002, -hd + .062, rim - .03), (-hw + .062, hd - .062, rim), OAK_EDGE)
    m.board((hw - .062, -hd + .062, rim - .03), (hw - .002, hd - .062, rim), OAK_EDGE)
    m.box((-hw + .062, -hd + .062, rim - .05), (hw - .062, hd - .062, rim - .014), SOIL, "concrete")
    rng = random.Random(2207)
    if m.hero:
        for k in range(150):
            x, y = rng.uniform(-hw + .08, hw - .08), rng.uniform(-hd + .08, hd - .08)
            m.block((rng.uniform(.018, .034), rng.uniform(.01, .02), .005),
                    Matrix.Translation((x, y, rim - .012)) @ Matrix.Rotation(rng.uniform(0., math.pi), 4, "Z"),
                    "#5a3f2a", "wood")
    lumps = 5
    for k in range(lumps):
        cx = -hw + .19 + k * (w - .38) / (lumps - 1)
        top = rim + .2 + .08 * ((k * 37) % 5) / 4
        m.lumpy((cx - .17, -.16, rim - .03), (cx + .17, .16, top), LEAVES[k % len(LEAVES)], "foliage",
                11 if m.hero else 3, .03, 300 + k, top=.8)
    limit = ((-hw + .012, -hd + .012, 0.), (hw - .012, hd - .012, h - .004))
    # A central upright leaf establishes the full height in the room mesh too.
    leaf(m, Vector((0., 0., rim - .04)), 0., 1.55, .53, .046, .05, SNAKE[0], 8 if m.hero else 3, limit)
    for c in range(4):
        cx = -hw + .37 + c * (w - .74) / 3
        cy = .03 if c % 2 else -.03
        for k in range(16):
            heading = rng.uniform(0., 2 * math.pi)
            base = Vector((cx + rng.uniform(-.04, .04), cy + rng.uniform(-.03, .03), rim - .04))
            args = (rng.uniform(1.25, 1.5), rng.uniform(.36, .5), rng.uniform(.04, .058), rng.uniform(.05, .3))
            if m.hero or k % 2 == 0:
                leaf(m, base, heading, *args, SNAKE[k % len(SNAKE)], 8 if m.hero else 2, limit)



DESK_STRETCH = ((.94, 1., 1.), (1.06, 1., 1.))
SPECS = (
    Spec("desk_workstation", "structure", "office", (1.7, .8, 1.28), desk_workstation, "desk", "office_desk",
         "workstation", stretch=DESK_STRETCH),
    Spec("desk_l_shaped", "structure", "office", (1.8, 1.6, 1.25), desk_l_shaped, "desk", "office_desk", "l_shaped",
         stretch=DESK_STRETCH),
    Spec("desk_reception", "obstacle", "office", (2.0, .9, 1.1), desk_reception, "desk", "office_desk", "reception"),
    Spec("cabinet_office_filing", "obstacle", "office", (.47, .62, 1.5), cabinet_office_filing, "cabinet",
         "office_cabinet", "filing"),
    Spec("cabinet_office_cupboard", "obstacle", "office", (1.0, .5, 2.05), cabinet_office_cupboard, "cabinet",
         "office_cabinet", "cupboard"),
    Spec("cabinet_office_bookcase", "obstacle", "office", (.9, .38, 1.96), cabinet_office_bookcase, "cabinet",
         "office_cabinet", "bookcase"),
    Spec("printer_copier", "obstacle", "office", (.62, .68, 1.18), printer_copier, "machine", "office_printer",
         "copier"),
    Spec("planter_trough", "obstacle", "office", (1.6, .45, 1.05), planter_trough, "barrier", "office_planter",
         "trough", repeat={"axis": "w", "pitch": 1.6, "start": None, "end": None}),
)
