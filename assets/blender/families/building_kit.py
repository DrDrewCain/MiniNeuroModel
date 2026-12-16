"""Structural and floor kit: columns, roof trusses, slabs, markings, kerbs, drains and loading-bay pieces."""
from __future__ import annotations

import math
import random

import bmesh
from mathutils import Matrix, Vector

from minimac_kit import (AXES, BLACK, BOLT, HAZARD_YELLOW, INK, WHITE, ZINC, Model, Point, Side, Spec, basis, box_sides,
                         shade)

UP = Vector((0., 0., 1.))
CONCRETE, CONCRETE_DARK, CONCRETE_LIGHT = "#8e9396", "#6c7276", "#a7abab"
GROUT = "#9d9e98"
STEEL_GREY, STEEL_DARK, WELD = "#56646d", "#3b4850", "#4b5359"
CONDUIT, SOCKET = "#8c979c", "#e7b416"
LINE_WHITE, LINE_YELLOW = "#e2e6e3", "#e5b31a"
Poly = list[tuple[float, float]]


def clip(points: Poly, u0: float, v0: float, u1: float, v1: float) -> Poly:
    for axis, limit, above in ((0, u0, True), (0, u1, False), (1, v0, True), (1, v1, False)):
        kept: Poly = []
        for i, a in enumerate(points):
            b = points[(i + 1) % len(points)]
            a_in = a[axis] >= limit if above else a[axis] <= limit
            b_in = b[axis] >= limit if above else b[axis] <= limit
            if a_in:
                kept.append(a)
            if a_in != b_in:
                t = (limit - a[axis]) / (b[axis] - a[axis])
                kept.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
        points = kept
        if len(points) < 3:
            return []
    return points


def area(points: Poly) -> float:
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(points, points[1:] + points[:1]))) / 2


def chevrons(m: Model, side: Side, u0: float, v0: float, u1: float, v1: float, depth: float, pitch: float,
             color: str = BLACK, part: str = "hazard", lean: float = 1.) -> None:
    rise = (v1 - v0) * lean
    start = u0 - abs(rise) - pitch
    for k in range(int((u1 - start) / pitch) + 2):
        s = start + k * pitch
        band = [(s, v0), (s + pitch / 2, v0), (s + pitch / 2 + rise, v1), (s + rise, v1)]
        cut = clip(band, u0, v0, u1, v1)
        if cut and area(cut) > 1e-6:
            m.face_prism(side, cut, depth - .0012, depth, color, part)


def weld(m: Model, a: Vector, b: Vector, radius: float = .0045) -> None:
    if not m.hero:
        return
    beads = max(2, round((b - a).length / (radius * 1.6)))
    for k in range(beads + 1):
        m.sphere(a.lerp(b, k / beads), radius, WELD, "metal", 8)


def ring_weld(m: Model, center: Vector, radius: float, bead: float = .0045) -> None:
    if not m.hero:
        return
    beads = max(8, round(math.tau * radius / (bead * 1.6)))
    for k in range(beads):
        a = math.tau * k / beads
        m.sphere(center + Vector((math.cos(a) * radius, math.sin(a) * radius, 0.)), bead, WELD, "metal", 8)


def thread(m: Model, center: Vector, axis: Vector, radius: float, length: float, pitch: float = .004) -> None:
    if not m.hero:
        return
    for k in range(int(length / pitch)):
        m.cylinder(center + axis * (k * pitch), axis, radius * 1.07, pitch * .45, shade(BOLT, 1.1), "metal", 12)


def anchor_bolt(m: Model, x: float, y: float, z: float, rod: float = .012) -> None:
    m.box((x - .032, y - .032, z), (x + .032, y + .032, z + .008), ZINC, "galvanised", m.pick(.002, 0.))
    m.cylinder((x, y, z + .018), "Z", rod * 1.75, .02, BOLT, "metal", 6, bevel=m.pick(.0015, 0.))
    m.cylinder((x, y, z + .035), "Z", rod * 1.75, .013, shade(BOLT, .88), "metal", 6, bevel=m.pick(.0012, 0.))
    m.cylinder((x, y, z + .0575), "Z", rod, .019, shade(BOLT, 1.08), "metal", m.seg(12, 6), top=rod * .82)
    thread(m, Vector((x, y, z + .044)), UP, rod, .022)


def number_plate(m: Model, side: Side, u: float, v: float, text: str, size: float, depth: float = 0.) -> None:
    span = len(text) * size * .85 - size * .3
    width, height = span + size * .9, size * 1.7
    m.plate(side, u - width / 2, v - height / 2, u + width / 2, v + height / 2, depth - .002, depth, WHITE, "label",
            m.pick(.001, 0.))
    m.digits(side, u - span / 2, v - size / 2, text, size, depth - .002, INK)
    if not m.hero:
        return
    edge = size * .09
    for a0, b0, a1, b1 in ((-width / 2 + edge, -height / 2 + edge, width / 2 - edge, -height / 2 + 2 * edge),
                           (-width / 2 + edge, height / 2 - 2 * edge, width / 2 - edge, height / 2 - edge),
                           (-width / 2 + edge, -height / 2 + edge, -width / 2 + 2 * edge, height / 2 - edge),
                           (width / 2 - 2 * edge, -height / 2 + edge, width / 2 - edge, height / 2 - edge)):
        m.plate(side, u + a0, v + b0, u + a1, v + b1, depth - .0024, depth - .002, INK, "label")
    for du in (-width / 2 + edge * 3.5, width / 2 - edge * 3.5):
        m.rivet(side.at(u + du, v, depth - .002), side.n)


def rough_block(m: Model, lo: Point, hi: Point, color: str, part: str, bevel: float, step: float, rough: float,
                chips: int, seed: int) -> None:
    if not m.hero:
        m.box(lo, hi, color, part, bevel)
        return
    size = Vector([b - a for a, b in zip(lo, hi)])
    piece = bmesh.new()
    bmesh.ops.create_cube(piece, size=1.)
    bmesh.ops.scale(piece, vec=size, verts=list(piece.verts))
    for axis in range(3):
        cuts = min(220, int(size[axis] / step))
        if cuts > 0:
            along = [e for e in piece.edges if abs(e.verts[0].co[axis] - e.verts[1].co[axis]) > 1e-7]
            bmesh.ops.subdivide_edges(piece, edges=along, cuts=cuts, use_grid_fill=True)
    piece.normal_update()
    sharp = [e for e in piece.edges if len(e.link_faces) == 2 and e.link_faces[0].normal.dot(e.link_faces[1].normal) < .5]
    edges = list(bmesh.ops.bevel(piece, geom=sharp, offset=bevel, offset_type="OFFSET", segments=2, profile=.5,
                                 affect="EDGES", clamp_overlap=True)["faces"])
    piece.normal_update()
    rng = random.Random(seed)
    for v in piece.verts:
        v.co -= v.normal * rng.uniform(0., rough)
    rims = list(dict.fromkeys(v for f in edges for v in f.verts))
    for _ in range(chips if rims else 0):
        hit = rims[rng.randrange(len(rims))]
        for other in [hit] + [e.other_vert(hit) for e in hit.link_edges]:
            other.co -= other.normal * rng.uniform(.002, .006)
    bmesh.ops.translate(piece, vec=[(a + b) / 2 for a, b in zip(lo, hi)], verts=list(piece.verts))
    m.merge(piece, color, part, edges)


def conduit(m: Model, x: float, y: float, z0: float, z1: float, wall: float) -> None:
    radius = .012
    m.cylinder((x, y, (z0 + z1) / 2), "Z", radius, z1 - z0, CONDUIT, "plastic", m.seg(14, 6))
    if not m.hero:
        return
    for k in range(int((z1 - z0) / .75) + 1):
        z = z0 + .08 + k * .75
        if z > z1 - .05:
            break
        m.box((wall, y - radius - .012, z - .009), (x + radius + .002, y + radius + .012, z + .009), ZINC, "galvanised",
              .001)
        for dy in (-radius - .007, radius + .007):
            m.screw(Vector((x + radius + .002, y + dy, z)), Vector((1., 0., 0.)))


def socket_box(m: Model, wall: float, y: float, z: float) -> None:
    m.box((wall, y - .05, z - .07), (wall + .065, y + .05, z + .07), "#7d878c", "plastic", m.pick(.006, .003))
    m.box((wall + .065, y - .045, z - .065), (wall + .072, y + .045, z + .065), "#9aa3a7", "plastic", m.pick(.003, 0.))
    m.cylinder((wall + .09, y, z - .012), "X", .03, .036, SOCKET, "plastic", m.seg(20, 8), bevel=m.pick(.003, 0.))
    m.box((wall + .106, y - .032, z + .012), (wall + .114, y + .032, z + .05), SOCKET, "plastic", m.pick(.002, 0.))
    if m.hero:
        m.cylinder((wall + .108, y, z - .012), "X", .021, .002, "#3c4348", "plastic", 16)
        for dy, dz in ((-.008, -.006), (.008, -.006), (0., -.022)):
            m.cylinder((wall + .1095, y + dy, z - .012 + dz), "X", .0035, .002, BLACK, "plastic", 8)
        for dy in (-.037, .037):
            for dz in (-.057, .057):
                m.screw(Vector((wall + .072, y + dy, z + dz)), Vector((1., 0., 0.)))
        m.cylinder((wall + .032, y, z - .082), "Z", .014, .024, "#2b3338", "plastic", 6)


def h_section(m: Model, half: float, flange: float, web: float, z0: float, z1: float) -> None:
    b = m.pick(.002, 0.)
    for sign in (-1, 1):
        y0, y1 = sorted((sign * half, sign * (half - flange)))
        m.box((-half, y0, z0), (half, y1, z1), STEEL_GREY, "paint", b)
    m.box((-web / 2, -half + flange, z0), (web / 2, half - flange, z1), STEEL_GREY, "paint", b)
    if not m.hero:
        return
    r = .016
    for sx in (-1, 1):
        for sy in (-1, 1):
            cx, cy = sx * (web / 2 + r), sy * (half - flange - r)
            a0 = math.atan2(0., -sx)
            sweep = math.remainder(math.atan2(sy, 0.) - a0, math.tau)
            arc = [(cx + r * math.cos(a0 + sweep * k / 6), cy + r * math.sin(a0 + sweep * k / 6)) for k in range(7)]
            m.prism([(sx * web / 2, sy * (half - flange))] + arc, z0, z1, STEEL_GREY, "paint")


def h_outline(half: float, flange: float, web: float) -> list[tuple[Vector, Vector, Vector]]:
    inner = half - flange
    runs = []
    for sy in (-1, 1):
        runs.append((Vector((-half, sy * half, 0.)), Vector((half, sy * half, 0.)), Vector((0., sy, 0.))))
        for sx in (-1, 1):
            runs.append((Vector((sx * web / 2, sy * inner, 0.)), Vector((sx * half, sy * inner, 0.)),
                         Vector((0., -sy, 0.))))
    for sx in (-1, 1):
        runs.append((Vector((sx * web / 2, -inner, 0.)), Vector((sx * web / 2, inner, 0.)), Vector((sx, 0., 0.))))
    return runs


def outline_weld(m: Model, runs: list[tuple[Vector, Vector, Vector]], z: float) -> None:
    lift = Vector((0., 0., z))
    for a, b, push in runs:
        weld(m, a + lift + push * .002, b + lift + push * .002)


def wrap_guard(m: Model, half: float, height: float, wall: float = .065) -> None:
    o = half - .012
    i = o - wall
    bevel = m.pick(.014, .008)
    for lo, hi in (((-o, -o, 0.), (o, -i, height)), ((-o, i, 0.), (o, o, height)),
                   ((-o, -i, 0.), (-i, i, height)), ((i, -i, 0.), (o, i, height))):
        m.box(lo, hi, HAZARD_YELLOW, "plastic", bevel)
    for name, s in box_sides(2 * o, 2 * o, height).items():
        if name == "top":
            continue
        span = s.half - .022 if name in ("front", "back") else i - .015
        chevrons(m, s, -span, .03, span, height - .03, 0., .17, BLACK, "hazard", .55)
        if not m.hero:
            continue
        for v in (.2, height - .2):
            m.band(s.at(-s.half + .02, v, -.0013), s.at(s.half - .02, v, -.0013), s.n, .045, .0016, "#20282e", "fabric")
        if name == "front":
            m.buckle(s.at(.12, .2, -.0029), s.n, s.u)
            m.buckle(s.at(-.12, height - .2, -.0029), s.n, s.u)
    if m.hero:
        for lo, hi in (((-o + .01, -o + .01, height), (o - .01, -i - .006, height + .005)),
                       ((-o + .01, i + .006, height), (o - .01, o - .01, height + .005))):
            m.box(lo, hi, "#262e33", "rubber", .002)


def h_column(m: Model, w: float, d: float, h: float, code: str = "B4") -> None:
    half, flange, web = .15, .018, .011
    m.slab((-.26, -.26, .002), (.26, .26, .035), GROUT, "concrete", .01, rough=.002, dents=3, chips=14)
    m.slab((-.23, -.23, .035), (.23, .23, .06), STEEL_DARK, "paint", .003, chips=6)
    for sx in (-1, 1):
        for sy in (-1, 1):
            anchor_bolt(m, sx * .18, sy * .18, .06)
    h_section(m, half, flange, web, .06, h - .033)
    for sy in (-1, 1):
        pts = [(sy * half, .06), (sy * .225, .06), (sy * .225, .08), (sy * half, .24)]
        m.prism(pts, -.006, .006, STEEL_GREY, "paint", "X", m.pick(.0015, 0.))
        for side in (-1, 1):
            weld(m, Vector((side * .009, sy * half, .063)), Vector((side * .009, sy * .225, .063)))
            weld(m, Vector((side * .009, sy * (half + .003), .065)), Vector((side * .009, sy * (half + .003), .235)))
    for sx in (-1, 1):
        pts = [(sx * web / 2, .06), (sx * .22, .06), (sx * .22, .085), (sx * web / 2, .27)]
        m.prism(pts, -.006, .006, STEEL_GREY, "paint", "Y", m.pick(.0015, 0.))
        for side in (-1, 1):
            weld(m, Vector((sx * (web / 2 + .003), side * .009, .063)), Vector((sx * .22, side * .009, .063)))
            weld(m, Vector((sx * (web / 2 + .003), side * .009, .065)), Vector((sx * (web / 2 + .003), side * .009, .265)))
    runs = h_outline(half, flange, web)
    outline_weld(m, runs, .063)
    outline_weld(m, runs, h - .036)
    m.box((-.2, -.19, h - .033), (.2, .19, h - .008), STEEL_DARK, "paint", m.pick(.003, 0.))
    if m.hero:
        for sx in (-1, 1):
            for sy in (-1, 1):
                m.bolt(Vector((sx * .155, sy * .17, h - .008)), UP, size=1.2)
    wrap_guard(m, min(w, d) / 2, 1.)
    front = Side(Vector((0., -half, 0.)), AXES["X"], AXES["Z"], Vector((0., -1., 0.)), half)
    number_plate(m, front, 0., 2.1, code, .07)
    wall = web / 2
    socket_box(m, wall, .07, 1.35)
    conduit(m, wall + .016, .07, 1.43, h - .5, wall)
    m.box((wall, .03, h - .5), (wall + .06, .11, h - .38), "#7d878c", "plastic", m.pick(.005, .002))


def concrete_column(m: Model, w: float, d: float, h: float, code: str = "C12") -> None:
    half = min(w, d) / 2 - .012
    top = h - .13
    rough_block(m, (-half, -half, 0.), (half, half, top), CONCRETE, "concrete", .018, .03, .0012, 70,
                m.rng.randrange(1 << 30))
    m.box((-.2, -.2, top), (.2, .2, top + .02), GROUT, "concrete", m.pick(.006, 0.))
    m.box((-.18, -.18, top + .02), (.18, .18, top + .045), STEEL_DARK, "paint", m.pick(.003, 0.))
    for sx in (-1, 1):
        for sy in (-1, 1):
            anchor_bolt(m, sx * .13, sy * .13, top + .045)
    leg, t = .1, .008
    for name, s in box_sides(2 * half, 2 * half, h).items():
        if name == "top":
            continue
        chevrons(m, s, -half + leg + .006, 0., half - leg - .006, 1., 0., .2, BLACK, "hazard", .6)
        m.plate(s, -half + leg + .006, 0., half - leg - .006, 1., -.0006, 0., HAZARD_YELLOW, "hazard")
        for u0, u1 in ((-half - t, -half + leg), (half - leg, half + t)):
            m.plate(s, u0, 0., u1, 1.2, -t, 0., ZINC, "galvanised", m.pick(.0015, 0.))
            if m.hero:
                cu = (u0 + u1) / 2 + (.004 if u0 < 0 else -.004)
                for v in (.12, .45, .78, 1.08):
                    m.screw(s.at(cu, v, -t), s.n)
        if m.hero:
            for v in (1.5, 3., 4.5):
                m.plate(s, -half + .02, v - .003, half - .02, v + .003, -.0004, 0., CONCRETE_DARK, "concrete")
            for v in (2.1, 3.6, 5.1):
                for u in (-half * .55, half * .55):
                    m.cylinder(s.at(u, v, -.0003), s.n, .014, .0006, CONCRETE_DARK, "concrete", 16)
                    m.cylinder(s.at(u, v, -.0008), s.n, .0095, .0012, CONCRETE_LIGHT, "concrete", 16)
    front = box_sides(2 * half, 2 * half, h)["front"]
    number_plate(m, front, 0., 1.55, code, .07)


def bollard(m: Model, x: float, y: float, turn: float, height: float, radius: float) -> None:
    frame = Matrix.Translation((x, y, .006)) @ Matrix.Rotation(turn, 4, "Z")
    m.block((.15, .15, .012), frame, STEEL_DARK, "paint", m.pick(.002, 0.))
    m.cylinder((x, y, .012 + height / 2), "Z", radius, height, HAZARD_YELLOW, "paint", m.seg(32, 12))
    m.sphere((x, y, .012 + height), radius, HAZARD_YELLOW, "paint", m.seg(24, 10), squash=.5)
    for z in (height * .58, height * .76):
        m.cylinder((x, y, z), "Z", radius + .0015, .06, BLACK, "hazard", m.seg(32, 12))
    if m.hero:
        for k in range(4):
            a = turn + math.pi / 4 + k * math.pi / 2
            m.bolt(Vector((x + math.cos(a) * .052, y + math.sin(a) * .052, .012)), UP)
        ring_weld(m, Vector((x, y, .015)), radius + .002, .0035)


def round_column(m: Model, w: float, d: float, h: float, code: str = "D7") -> None:
    r = .162
    m.slab((-.28, -.28, .002), (.28, .28, .035), GROUT, "concrete", .01, rough=.002, dents=3, chips=14)
    m.slab((-.25, -.25, .035), (.25, .25, .065), STEEL_DARK, "paint", .003, chips=6)
    for sx in (-1, 1):
        for sy in (-1, 1):
            anchor_bolt(m, sx * .19, sy * .19, .065)
    m.cylinder((0., 0., (.065 + h - .035) / 2), "Z", r, h - .1, STEEL_GREY, "paint", m.seg(48, 20))
    for k in range(4):
        gusset(m, k * math.pi / 2, r)
    ring_weld(m, Vector((0., 0., .068)), r + .003)
    m.box((-.22, -.22, h - .035), (.22, .22, h - .01), STEEL_DARK, "paint", m.pick(.003, 0.))
    ring_weld(m, Vector((0., 0., h - .038)), r + .003)
    if m.hero:
        for sx in (-1, 1):
            for sy in (-1, 1):
                m.bolt(Vector((sx * .17, sy * .17, h - .01)), UP, size=1.3)
    radius, height = .057, .86
    for k in range(8):
        a = k * math.pi / 4
        bollard(m, .31 * math.cos(a), .31 * math.sin(a), a, height, radius)
    for z in (.45, .8):
        n = m.seg(48, 24)
        pts = [(.31 * math.cos(math.tau * i / n), .31 * math.sin(math.tau * i / n), z) for i in range(n + 1)]
        m.tube(pts, .0213, "#d9a514", "paint", m.seg(12, 6))
    for z in (1.98, 2.24):
        m.cylinder((0., 0., z), "Z", r + .002, .025, ZINC, "galvanised", m.seg(48, 20))
    m.box((-.03, -r - .016, 2.0), (.03, -r + .01, 2.22), ZINC, "galvanised", m.pick(.002, 0.))
    front = Side(Vector((0., -r - .016, 0.)), AXES["X"], AXES["Z"], Vector((0., -1., 0.)), .1)
    number_plate(m, front, 0., 2.11, code, .07)
    m.solid((-.385, -.385, 0.), (.385, .385, .92))
    m.solid((-.17, -.2, .92), (.17, .17, h - .04))
    m.solid((-.22, -.22, h - .04), (.22, .22, h))


def gusset(m: Model, angle: float, r: float) -> None:
    rotation = Matrix.Rotation(angle, 4, "Z")
    pts = [(r - .004, .065), (.235, .065), (.235, .09), (r - .004, .27)]
    piece = bmesh.new()
    lower = [piece.verts.new(rotation @ Vector((x, -.006, z))) for x, z in pts]
    upper = [piece.verts.new(rotation @ Vector((x, .006, z))) for x, z in pts]
    piece.faces.new(lower)
    piece.faces.new(upper)
    for i in range(len(pts)):
        j = (i + 1) % len(pts)
        piece.faces.new((lower[i], lower[j], upper[j], upper[i]))
    m.merge(piece, STEEL_GREY, "paint")
    for side in (-1, 1):
        weld(m, rotation @ Vector((r + .002, side * .009, .068)), rotation @ Vector((.235, side * .009, .068)))
        weld(m, rotation @ Vector((r + .003, side * .009, .07)), rotation @ Vector((r + .003, side * .009, .265)))


def top_side(z: float) -> Side:
    return Side(Vector((0., 0., z)), AXES["X"], AXES["Y"], UP, 1.)


def blob(rng: random.Random, cx: float, cy: float, rx: float, ry: float, points: int, turn: float = 0.) -> Poly:
    c, s = math.cos(turn), math.sin(turn)
    out: Poly = []
    for k in range(points):
        a = math.tau * k / points
        f = rng.uniform(.62, 1.)
        x, y = math.cos(a) * rx * f, math.sin(a) * ry * f
        out.append((cx + x * c - y * s, cy + x * s + y * c))
    return out


def arc_band(cx: float, cy: float, radius: float, width: float, a0: float, a1: float, segments: int) -> Poly:
    outer = [(cx + (radius + width / 2) * math.cos(a0 + (a1 - a0) * k / segments),
              cy + (radius + width / 2) * math.sin(a0 + (a1 - a0) * k / segments)) for k in range(segments + 1)]
    inner = [(cx + (radius - width / 2) * math.cos(a0 + (a1 - a0) * k / segments),
              cy + (radius - width / 2) * math.sin(a0 + (a1 - a0) * k / segments)) for k in range(segments, -1, -1)]
    return outer + inner


def ribbon(points: list[tuple[float, float]], width: float) -> list[Poly]:
    quads = []
    for (x0, y0), (x1, y1) in zip(points, points[1:]):
        length = math.hypot(x1 - x0, y1 - y0)
        if length < 1e-6:
            continue
        nx, ny = -(y1 - y0) / length * width / 2, (x1 - x0) / length * width / 2
        quads.append([(x0 - nx, y0 - ny), (x1 - nx, y1 - ny), (x1 + nx, y1 + ny), (x0 + nx, y0 + ny)])
    return quads


def inside(points: Poly, limit_x: float, limit_y: float) -> bool:
    return all(abs(x) <= limit_x and abs(y) <= limit_y for x, y in points)


def decal(m: Model, points: Poly, z: float, lift: float, color: str, part: str, limit: tuple[float, float]) -> None:
    if len(points) >= 3 and inside(points, *limit):
        m.face_prism(top_side(z), points, -lift, 0., color, part)


def slab(m: Model, w: float, d: float, h: float, tone: str = "#959a9a", stains: int = 3, tyres: int = 0,
         patch: bool = False, cracks: int = 0) -> None:
    hw, hd, groove = w / 2, d / 2, .002
    m.box((-hw + groove, -hd + groove, 0.), (hw - groove, hd - groove, h), tone, "concrete", m.pick(.0012, 0.))
    for lo, hi in (((hw - groove, -hd, 0.), (hw, hd, h - .006)), ((-hw, -hd, 0.), (-hw + groove, hd, h - .006)),
                   ((-hw, hd - groove, 0.), (hw, hd, h - .006)), ((-hw, -hd, 0.), (hw, -hd + groove, h - .006))):
        m.box(lo, hi, "#3d4246", "rubber")
    m.solid((-hw, -hd, 0.), (hw, hd, h))
    rng = random.Random(int(tone[1:], 16) + stains * 7 + tyres * 31 + cracks * 131 + int(patch))
    limit = (hw - .02, hd - .02)
    swirls = m.seg(26, 12)
    for k in range(swirls):
        cx, cy = rng.uniform(-hw + .7, hw - .7), rng.uniform(-hd + .7, hd - .7)
        a0 = rng.uniform(0., math.tau)
        band = arc_band(cx, cy, rng.uniform(.3, .62), rng.uniform(.05, .12), a0, a0 + rng.uniform(1.2, 2.6),
                        m.seg(14, 7))
        decal(m, band, h, .0001 + k * .00005, shade(tone, rng.choice((1.06, 1.09, .95))), "concrete", limit)
    for k in range(stains):
        r = rng.uniform(.12, .42)
        points = blob(rng, rng.uniform(-hw + .5, hw - .5), rng.uniform(-hd + .5, hd - .5), r, r * rng.uniform(.5, 1.),
                      m.seg(18, 10), rng.uniform(0., math.pi))
        decal(m, points, h, .0015 + k * .00005, rng.choice(("#5f6161", "#6b6a64", "#73705f")), "concrete", limit)
    for k in range(tyres):
        y = rng.uniform(-hd + .4, hd - .4)
        bend = rng.uniform(-.35, .35)
        track = [(-hw + .03 + (w - .06) * t / 16, y + bend * math.sin(math.pi * t / 16)) for t in range(17)]
        for quad in ribbon(track, rng.uniform(.14, .2)):
            decal(m, quad, h, .0021 + k * .00005, "#585c5e", "rubber", limit)
    if patch:
        x0, y0 = rng.uniform(-hw + .4, -.6), rng.uniform(-hd + .4, -.6)
        x1, y1 = x0 + rng.uniform(.9, 1.4), y0 + rng.uniform(.7, 1.1)
        decal(m, [(x0, y0), (x1, y0), (x1, y1), (x0, y1)], h, .0024, shade(tone, .86), "concrete", limit)
        for a0, b0, a1, b1 in ((x0, y0, x1, y0 + .006), (x0, y1 - .006, x1, y1), (x0, y0, x0 + .006, y1),
                               (x1 - .006, y0, x1, y1)):
            decal(m, [(a0, b0), (a1, b0), (a1, b1), (a0, b1)], h, .0026, "#3f4447", "rubber", limit)
    if not m.hero:
        return
    for k in range(cracks):
        x, y = rng.uniform(-hw + .3, hw - .3), rng.uniform(-hd + .3, hd - .3)
        heading = rng.uniform(0., math.tau)
        path = [(x, y)]
        for _ in range(26):
            heading += rng.uniform(-.7, .7)
            x, y = x + math.cos(heading) * .05, y + math.sin(heading) * .05
            path.append((x, y))
        for quad in ribbon(path, .0022):
            decal(m, quad, h, .0028, "#4a4e50", "concrete", limit)
    for _ in range(140):
        cx, cy = rng.uniform(-hw + .05, hw - .05), rng.uniform(-hd + .05, hd - .05)
        decal(m, blob(rng, cx, cy, .004, .004, 6), h, .0002, "#6f7475", "concrete", limit)


def oriented(points: Poly) -> Poly:
    signed = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(points, points[1:] + points[:1]))
    return points if signed > 0 else points[::-1]


def jagged(m: Model, points: Poly, step: float, jitter: float, hw: float) -> Poly:
    if not m.hero:
        return points
    points = oriented(points)
    out: Poly = []
    for a, b in zip(points, points[1:] + points[:1]):
        out.append(a)
        on_edge = abs(abs(a[0]) - hw) < 1e-6 and abs(a[0] - b[0]) < 1e-6
        length = math.hypot(b[0] - a[0], b[1] - a[1])
        count = int(length / step)
        if on_edge or count < 2:
            continue
        nx, ny = -(b[1] - a[1]) / length, (b[0] - a[0]) / length
        for k in range(1, count):
            t = k / count
            push = m.rng.uniform(0., jitter)
            out.append((a[0] + (b[0] - a[0]) * t + nx * push, a[1] + (b[1] - a[1]) * t + ny * push))
    return out


def paint(m: Model, points: Poly, color: str, hw: float, hd: float) -> None:
    xs, ys = [p[0] for p in points], [p[1] for p in points]
    if not m.hero and len(points) == 4:
        m.box((min(xs), min(ys), 0.), (max(xs), max(ys), .003), color, "plastic")
        return
    m.face_prism(top_side(.003), jagged(m, points, .02, .0025, hw), 0., .003, color, "plastic")


def wear(m: Model, area_points: Poly, count: int, hw: float, hd: float) -> None:
    if not m.hero:
        return
    xs, ys = [p[0] for p in area_points], [p[1] for p in area_points]
    for k in range(count):
        cx = m.rng.uniform(min(xs) + .015, max(xs) - .015)
        cy = m.rng.uniform(min(ys) + .015, max(ys) - .015)
        r = m.rng.uniform(.004, .014)
        chip = blob(m.rng, cx, cy, r, r * m.rng.uniform(.5, 1.), 7)
        if inside(chip, hw - .002, hd - .002):
            color = "#8e9393" if k % 3 else "#4d5153"
            m.face_prism(top_side(.003), chip, -.0003, 0., color, "concrete" if k % 3 else "rubber")


def rect(x0: float, y0: float, x1: float, y1: float) -> Poly:
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


def mark_line(m: Model, w: float, d: float, h: float, color: str = LINE_YELLOW, dash: float = 0.) -> None:
    hw, hd = w / 2, d / 2
    pieces = [rect(-hw, -hd, hw, hd)] if dash <= 0 else [rect(-hw, -hd, -hw + dash / 2, hd), rect(hw - dash / 2, -hd, hw, hd)]
    for points in pieces:
        paint(m, points, color, hw, hd)
        wear(m, points, int((points[1][0] - points[0][0]) * 30), hw, hd)
    m.solid((-hw, -hd, 0.), (hw, hd, .003))


def mark_bay_corner(m: Model, w: float, d: float, h: float, width: float = .1) -> None:
    hw, hd = w / 2, d / 2
    shape = [(-hw, -hd), (hw, -hd), (hw, -hd + width), (-hw + width, -hd + width), (-hw + width, hd), (-hw, hd)]
    m.face_prism(top_side(.003), jagged(m, shape, .02, .0025, hw), 0., .003, LINE_YELLOW, "plastic")
    wear(m, rect(-hw, -hd, hw, -hd + width), 14, hw, hd)
    wear(m, rect(-hw, -hd, -hw + width, hd), 14, hw, hd)
    m.solid((-hw, -hd, 0.), (hw, hd, .003))


def mark_crossing(m: Model, w: float, d: float, h: float) -> None:
    hw, hd = w / 2, d / 2
    for sy in (-1, 1):
        y0, y1 = sorted((sy * hd, sy * (hd - .1)))
        paint(m, rect(-hw, y0, hw, y1), LINE_YELLOW, hw, hd)
        wear(m, rect(-hw, y0, hw, y1), 12, hw, hd)
    stripe = rect(-w / 4, -hd + .2, w / 4, hd - .2)
    paint(m, stripe, LINE_WHITE, hw, hd)
    wear(m, stripe, 60, hw, hd)
    m.solid((-hw, -hd, 0.), (hw, hd, .003))


def mark_arrow(m: Model, w: float, d: float, h: float) -> None:
    hw, hd = w / 2, d / 2
    shaft = w / 6
    shape = [(-shaft, -hd), (shaft, -hd), (shaft, hd - w * .85), (hw, hd - w * .85), (0., hd), (-hw, hd - w * .85),
             (-shaft, hd - w * .85)]
    m.face_prism(top_side(.003), jagged(m, shape, .02, .0025, hw), 0., .003, LINE_WHITE, "plastic")
    wear(m, rect(-shaft, -hd, shaft, hd - w * .85), 30, hw, hd)
    m.solid((-hw, -hd, 0.), (hw, hd, .003))


def kerb_section(d: float, h: float) -> Poly:
    return [(d / 2, 0.), (d / 2, h), (-d / 2 + .04, h), (-d / 2, h - .04), (-d / 2, 0.)]


def kerb_scuffs(m: Model, x0: float, x1: float, d: float, h: float, seed: int) -> None:
    if not m.hero:
        return
    rng = random.Random(seed)
    top = top_side(h)
    for k in range(int((x1 - x0) * 14)):
        cx, cy = rng.uniform(x0 + .02, x1 - .02), rng.uniform(-d / 2 + .05, d / 2 - .015)
        r = rng.uniform(.006, .02)
        m.face_prism(top, blob(rng, cx, cy, r, r * .7, 7), -.0004, 0., CONCRETE_LIGHT, "concrete")
    slope = Side(Vector((0., -d / 2 + .02, h - .02)), AXES["X"], Vector((0., 1., 1.)).normalized(),
                 Vector((0., -1., 1.)).normalized(), .5)
    for k in range(int((x1 - x0) * 6)):
        cx = rng.uniform(x0 + .06, x1 - .06)
        length = rng.uniform(.05, .14)
        m.face_prism(slope, [(cx - length, -.008), (cx + length, -.01), (cx + length * .8, .006), (cx - length * .9, .01)],
                     -.0004, 0., "#2a2e31", "rubber")


def kerb(m: Model, w: float, d: float, h: float, colors: tuple[str, str] = ("#dcae1f", "#1f2529")) -> None:
    hw = w / 2
    section = kerb_section(d, h)
    for k, (x0, x1) in enumerate(((-hw, 0.), (0., hw))):
        m.prism(section, x0, x1, colors[k], "concrete", "X", m.pick(.004, 0.))
        kerb_scuffs(m, x0, x1, d, h, 17 + k)
    m.solid((-hw, -d / 2, 0.), (hw, d / 2, h))


def kerb_corner(m: Model, w: float, d: float, h: float, color: str = "#dcae1f") -> None:
    a, c = w / 2, .04
    points = [(-a, -a, 0.), (a, -a, 0.), (a, a, 0.), (-a, a, 0.), (-a + c, -a + c, h), (a, -a + c, h), (a, a, h),
              (-a + c, a, h), (a, -a, h - c), (-a, -a, h - c), (-a, a, h - c)]
    piece = bmesh.new()
    verts = [piece.verts.new(p) for p in points]
    bmesh.ops.convex_hull(piece, input=verts)
    m.merge(piece, color, "concrete")
    kerb_scuffs(m, -a, a, w, h, 23)
    m.solid((-a, -a, 0.), (a, a, h))


def drain_slot(m: Model, w: float, d: float, h: float) -> None:
    hw, hd, rail, side = w / 2, d / 2, .025, .007
    grate = "#7f8b91"
    m.box((-hw, -hd + rail, 0.), (hw, hd - rail, .006), "#141a1f", "rubber")
    for sy in (-1, 1):
        y0, y1 = sorted((sy * hd, sy * (hd - rail)))
        m.box((-hw, y0, 0.), (hw, y1, h), ZINC, "galvanised")
        y0, y1 = sorted((sy * (hd - rail), sy * (hd - rail - side)))
        m.box((-hw, y0, .006), (hw, y1, h - .001), grate, "galvanised")
    bars = int(w / .03)
    inner = hd - rail - side
    for k in range(bars):
        x = -hw + (k + .5) * w / bars
        m.box((x - .0025, -inner, .008), (x + .0025, inner, h - .001), grate, "galvanised", m.pick(.0006, 0.))
    m.solid((-hw, -hd, 0.), (hw, hd, h))
    if not m.hero:
        return
    for x in (-hw / 2, hw / 2):
        m.box((x - .012, -inner, .008), (x + .012, inner, h - .0008), shade(grate, .92), "galvanised", .001)
        m.bolt(Vector((x, 0., h - .0008)), UP, shade(BOLT, 1.1), .7)
    rng = random.Random(5)
    for _ in range(40):
        x, y = rng.uniform(-hw + .02, hw - .02), rng.uniform(-inner + .004, inner - .004)
        m.sphere((x, y, .0065), rng.uniform(.002, .004), rng.choice(("#5b4a36", "#4a4f4c", "#6e5b3f")), "concrete", 6,
                 squash=.5)
    for sy in (-1, 1):
        for k in range(int(w / .05)):
            x = -hw + .025 + k * .05
            m.box((x - .006, sy * (hd - .0125) - .004, h), (x + .006, sy * (hd - .0125) + .004, h + .0006),
                  shade(ZINC, 1.08), "galvanised")


def drain_round(m: Model, w: float, d: float, h: float) -> None:
    r = min(w, d) / 2
    cast = "#3d464c"
    segments = m.seg(64, 24)
    m.ring(r - .03, r, 0., h, cast, "metal", segments)
    m.cylinder((0., 0., .002), "Z", r - .029, .004, "#11171b", "rubber", segments)
    m.cylinder((0., 0., (h - .002 + .006) / 2), "Z", .032, h - .008, cast, "metal", m.seg(24, 10), bevel=m.pick(.002, 0.))
    for radius in (.065, .1):
        m.ring(radius - .006, radius + .006, .006, h - .002, cast, "metal", segments)
    m.ring(r - .036, r - .029, .004, h - .002, cast, "metal", segments)
    for k in range(12):
        a = math.tau * k / 12
        length = r - .036 - .03
        frame = Matrix.Translation((math.cos(a) * (.03 + length / 2), math.sin(a) * (.03 + length / 2), (h + .004) / 2)) \
            @ Matrix.Rotation(a, 4, "Z")
        m.block((length, .008, h - .006), frame, cast, "metal", m.pick(.001, 0.))
    m.solid((-r, -r, 0.), (r, r, h))
    if not m.hero:
        return
    for k in range(4):
        a = math.pi / 4 + k * math.pi / 2
        m.screw(Vector((math.cos(a) * (r - .015), math.sin(a) * (r - .015), h)), UP)
    for k in range(48):
        a = math.tau * (k + .5) / 48
        m.cylinder((math.cos(a) * (r - .009), math.sin(a) * (r - .009), h + .0004), "Z", .0025, .0008, shade(cast, 1.2),
                   "metal", 6)


TRUSS_BASE, TRUSS_END, TRUSS_SLOPE, CHORD = 6.02, .5, 1 / 6, .1
GAP, PURLIN_DEPTH, PURLIN_FLANGE = .01, .2, .065


def chord_top(y: float, span: float) -> float:
    return TRUSS_BASE + TRUSS_END + (span / 2 - abs(y)) * TRUSS_SLOPE


def angle_bar(m: Model, start: Vector, end: Vector, leg: float, t: float, out: Vector, up: Vector, color: str) -> None:
    axis = end - start
    if axis.length < 1e-4:
        return
    frame = basis(axis, up)
    side = 1. if out.dot(frame.col[1].to_3d()) > 0 else -1.
    center = (start + end) / 2
    b = m.pick(.0012, 0.)
    for size, offset in (((axis.length, leg, t), (0., side * leg / 2, t / 2)),
                         ((axis.length, t, leg), (0., side * t / 2, leg / 2))):
        m.block(size, Matrix.Translation(center) @ frame @ Matrix.Translation(offset), color, "paint", b)


def double_angle(m: Model, start: Vector, end: Vector, leg: float, t: float, up: Vector, centred: bool) -> None:
    axis = (end - start).normalized()
    upn = (up - axis * up.dot(axis)).normalized()
    shift = -upn * (leg / 2) if centred else Vector((0., 0., 0.))
    for sx in (-1., 1.):
        heel = Vector((sx * GAP / 2, 0., 0.)) + shift
        angle_bar(m, start + heel, end + heel, leg, t, Vector((sx, 0., 0.)), upn, STEEL_GREY)


def through_bolt(m: Model, y: float, z: float, t: float = .008) -> None:
    if not m.hero:
        return
    m.bolt(Vector((GAP / 2 + t, y, z)), Vector((1., 0., 0.)), BOLT, 1.4)
    m.bolt(Vector((-GAP / 2 - t, y, z)), Vector((-1., 0., 0.)), shade(BOLT, .9), 1.4)


def gusset_plate(m: Model, points: Poly) -> None:
    m.prism(points, -GAP / 2, GAP / 2, STEEL_DARK, "paint", "X", m.pick(.0015, 0.))


def truss(m: Model, span: float) -> None:
    half = span / 2
    under = TRUSS_BASE
    for sy in (-1, 1):
        y0, y1 = sorted((sy * half, sy * (half - .3)))
        m.box((-.13, y0, TRUSS_BASE - .02), (.13, y1, TRUSS_BASE), STEEL_DARK, "paint", m.pick(.003, 0.))
    double_angle(m, Vector((0., -half + .02, under)), Vector((0., half - .02, under)), .08, .008, UP, False)
    for sy in (-1, 1):
        eave = Vector((0., sy * (half - .02), chord_top(sy * (half - .02), span)))
        ridge = Vector((0., 0., chord_top(0., span)))
        double_angle(m, eave, ridge, .1, .01, -UP, False)
    panels = 12
    pitch = span / panels
    for k in range(panels + 1):
        y = -half + k * pitch
        yy = max(-half + .06, min(half - .06, y))
        top = chord_top(yy, span) - CHORD - .01
        double_angle(m, Vector((0., yy, under + .09)), Vector((0., yy, top)), .06, .006, Vector((0., 1., 0.)), True)
        bottom_gusset(m, yy, half)
        top_gusset(m, yy, span)
        for dz in (.13, .22):
            through_bolt(m, yy, under + dz, .006)
            through_bolt(m, yy, top - dz + .09, .006)
        for dy in (-.1, .1):
            if abs(yy + dy) < half - .02:
                through_bolt(m, yy + dy, under + .05)
                through_bolt(m, yy + dy, chord_top(yy + dy, span) - .055, .01)
    for k in range(panels):
        outer, inner = (k, k + 1) if k < panels // 2 else (k + 1, k)
        yo, yi = -half + outer * pitch, -half + inner * pitch
        yo = max(-half + .06, min(half - .06, yo))
        direction = 1. if yi > yo else -1.
        start = Vector((0., yo + direction * .07, chord_top(yo + direction * .07, span) - CHORD - .06))
        end = Vector((0., yi - direction * .07, under + .14))
        double_angle(m, start, end, .06, .006, Vector((0., direction, 0.)).cross(Vector((1., 0., 0.))), True)
        for t in (.1, .18):
            p = start.lerp(end, t / (end - start).length)
            through_bolt(m, p.y, p.z, .006)
            q = end.lerp(start, t / (end - start).length)
            through_bolt(m, q.y, q.z, .006)
    for k in range(6):
        y0 = -half + k * span / 6
        y1 = y0 + span / 6
        m.solid((-.14, y0, TRUSS_BASE - .02), (.14, y1, max(chord_top(y0, span), chord_top(y1, span)) + .02))


def bottom_gusset(m: Model, y: float, half: float) -> None:
    y0, y1 = max(-half, y - .2), min(half, y + .2)
    gusset_plate(m, [(y0, TRUSS_BASE + .03), (y1, TRUSS_BASE + .03), (y1, TRUSS_BASE + .2), (y + .06, TRUSS_BASE + .32),
                     (y - .06, TRUSS_BASE + .32), (y0, TRUSS_BASE + .2)])


def top_gusset(m: Model, y: float, span: float) -> None:
    half = span / 2
    y0, y1 = max(-half, y - .2), min(half, y + .2)
    points = [(y0, chord_top(y0, span) - .035)]
    if y0 < 0. < y1:
        points.append((0., chord_top(0., span) - .035))
    points += [(y1, chord_top(y1, span) - .035), (y1, chord_top(y1, span) - .2), (y + .06, chord_top(y, span) - .34),
               (y - .06, chord_top(y, span) - .34), (y0, chord_top(y0, span) - .2)]
    gusset_plate(m, points)


def purlin(m: Model, y: float, span: float, x0: float, x1: float) -> None:
    sy = 1. if y > 0 else -1.
    theta = math.atan(TRUSS_SLOPE)
    tangent = Vector((0., -sy * math.cos(theta), math.sin(theta)))
    normal = Vector((0., sy * math.sin(theta), math.cos(theta)))
    base = Vector(((x0 + x1) / 2, y, chord_top(y, span)))
    frame = Matrix((Vector((1., 0., 0.)), tangent, normal)).transposed().to_4x4()
    t, depth, flange, lip = .0022, PURLIN_DEPTH, PURLIN_FLANGE, .02
    length = x1 - x0
    color = "#9aa6ad"
    for (a0, a1), (b0, b1) in (((-t / 2, t / 2), (0., depth)), ((0., flange), (0., t)), ((-flange, 0.), (depth - t, depth)),
                               ((flange - t, flange), (0., lip)), ((-flange, -flange + t), (depth - lip, depth))):
        m.block((length, a1 - a0, b1 - b0), Matrix.Translation(base) @ frame @
                Matrix.Translation((0., (a0 + a1) / 2, (b0 + b1) / 2)), color, "galvanised")
    cleat = Matrix.Translation(Vector((0., y, chord_top(y, span)))) @ frame
    for size, offset in (((.12, .08, .008), (0., -t / 2 - .04, .004)), ((.12, .008, .15), (0., -t / 2 - .004, .075))):
        m.block(size, cleat @ Matrix.Translation(offset), STEEL_DARK, "paint", m.pick(.001, 0.))
    if m.hero:
        for dx in (-.03, .03):
            m.bolt((cleat @ Vector((dx, -t / 2 - .008, .05))).to_3d(), -tangent, BOLT, 1.1)
            m.bolt((cleat @ Vector((dx, -t / 2 - .05, .008))).to_3d(), normal, BOLT, 1.1)
            m.bolt((cleat @ Vector((dx, t / 2, .05))).to_3d(), tangent, shade(BOLT, .9), 1.1)
    corners = [base + frame.to_3x3() @ Vector((0., a, b)) for a in (-flange - .03, flange) for b in (0., depth)]
    ys, zs = [c.y for c in corners], [c.z for c in corners]
    m.solid((x0, min(ys), min(zs)), (x1, max(ys), max(zs)))


def sag_rods(m: Model, ys: list[float], span: float, x: float) -> None:
    if not m.hero:
        return
    for a, b in zip(ys, ys[1:]):
        if a * b <= 0:
            continue
        pa = Vector((x, a, chord_top(a, span) + PURLIN_DEPTH / 2))
        pb = Vector((x, b, chord_top(b, span) + PURLIN_DEPTH / 2))
        m.rod(pa, pb, .006, ZINC, "galvanised", 8)
        for p in (pa, pb):
            m.cylinder(p, pb - pa, .011, .02, BOLT, "metal", 6)


def roof_truss_bay(m: Model, w: float, d: float, h: float, purlins: str = "both") -> None:
    truss(m, d)
    hw = w / 2
    x0, x1 = {"both": (-hw, hw), "start": (-.09, hw), "end": (-hw, .09)}[purlins]
    theta = math.atan(TRUSS_SLOPE)
    along = [.12, 1.6, 3.05, 4.5, 5.95]
    ys = []
    for sy in (-1, 1):
        for s in along:
            y = sy * (d / 2 - s * math.cos(theta))
            purlin(m, y, d, x0, x1)
            ys.append(y)
    ys.sort()
    for x in (x0 + (x1 - x0) * .25, x0 + (x1 - x0) * .75):
        sag_rods(m, ys, d, x)


def curtain(m: Model, x0: float, x1: float, z0: float, z1: float, y: float, color: str,
            stripe: tuple[float, float] | None, stripe_color: str, phase: float, flat: bool = False) -> None:
    thick = .006
    if not m.hero:
        m.box((x0, y - thick / 2, z0), (x1, y + thick / 2, z1), color, "fabric")
        if stripe is not None:
            lo, hi = stripe
            if flat:
                m.box((x0 + .01, y - thick / 2 - .001, lo), (x1 - .01, y - thick / 2, hi), stripe_color, "fabric")
            else:
                m.box((lo, y - thick / 2 - .001, z0 + .02), (hi, y - thick / 2, z1 - .02), stripe_color, "fabric")
        return
    width, height = x1 - x0, z1 - z0
    piece = bmesh.new()
    bmesh.ops.create_cube(piece, size=1.)
    bmesh.ops.scale(piece, vec=(width, thick, height), verts=list(piece.verts))
    for axis, cuts in ((0, max(2, int(width / .025))), (2, max(2, int(height / .045)))):
        along = [e for e in piece.edges if abs(e.verts[0].co[axis] - e.verts[1].co[axis]) > 1e-7]
        bmesh.ops.subdivide_edges(piece, edges=along, cuts=cuts, use_grid_fill=True)
    for v in piece.verts:
        u = v.co.x / width + .5
        t = v.co.z / height + .5
        v.co.y += .009 * math.sin(math.tau * u * 1.6 + phase) * (1.15 - t) + .003 * math.sin(math.tau * t * 3 + phase)
    bmesh.ops.translate(piece, vec=((x0 + x1) / 2, y, (z0 + z1) / 2), verts=list(piece.verts))
    alt: dict[bmesh.types.BMFace, tuple[str, str]] = {}
    if stripe is not None:
        lo, hi = stripe
        for face in piece.faces:
            c = face.calc_center_median()
            if (lo <= c.z <= hi) if flat else (lo <= c.x <= hi):
                alt[face] = (stripe_color, "fabric")
    m.merge(piece, color, "fabric", alt=alt)


def tube_frame(m: Model, lo: Point, hi: Point) -> None:
    m.box(lo, hi, ZINC, "galvanised", m.pick(.004, 0.))


def dockkit_shelter(m: Model, w: float, d: float, h: float, opening: float = 2.2) -> None:
    hw, hd = w / 2, d / 2
    inner = opening / 2
    head = h - .95
    fabric, stripe = "#1d2429", HAZARD_YELLOW
    for sx in (-1, 1):
        xo, xi = sx * (hw - .03), sx * (hw - .09)
        xa, xb = sorted((xo, xi))
        for y0, y1 in ((-hd + .02, -hd + .07), (hd - .07, hd - .02)):
            tube_frame(m, (xa, y0, .25), (xb, y1, h - .06))
        tube_frame(m, (xa, -hd + .02, h - .12), (xb, hd - .02, h - .06))
        tube_frame(m, (xa, -hd + .02, 1.2), (xb, hd - .02, 1.26))
        side_lo, side_hi = sorted((sx * hw, sx * (hw - .02)))
        m.box((side_lo, -hd + .01, .2), (side_hi, hd - .01, h - .02), "#262e34", "fabric", m.pick(.004, 0.))
        strips = 3
        span = (hw - inner) / strips
        for k in range(strips):
            a, b = sorted((sx * (hw - k * span - .004), sx * (hw - (k + 1) * span + .004)))
            band = None
            if k == strips - 1:
                band = (a + .03, a + .1) if sx > 0 else (b - .1, b - .03)
            curtain(m, a, b, .12, h - .1, -hd + .03, fabric, band, stripe, k * 1.7 + sx)
        m.solid((min(sx * hw, sx * inner), -hd, .12), (max(sx * hw, sx * inner), hd, h))
        if m.hero:
            for y in (-hd + .1, hd - .12):
                for z in (.6, 1.8, 3.):
                    m.bolt(Vector((sx * hw, y, z)), Vector((sx, 0., 0.)), BOLT, 1.2)
            for z in (.5, 1.5, 2.5, h - .3):
                m.box((xa - .01, hd - .01, z - .06), (xb + .01, hd, z + .06), STEEL_DARK, "paint", .002)
                for dz in (-.035, .035):
                    m.bolt(Vector(((xa + xb) / 2, hd - .01, z + dz)), Vector((0., -1., 0.)), BOLT, 1.2)
    for y0, y1 in ((-hd + .02, -hd + .07), (hd - .07, hd - .02)):
        tube_frame(m, (-hw + .03, y0, h - .12), (hw - .03, y1, h - .06))
    m.box((-hw, -hd, h - .06), (hw, hd, h), "#2b3339", "fabric", m.pick(.006, 0.))
    count = 11
    pitch = (2 * inner) / count
    for k in range(count):
        a = -inner + k * pitch + .004
        curtain(m, a, a + pitch - .008, head, h - .08, -hd + .03, fabric, (head + .12, head + .2), WHITE, k * .9, True)
    m.box((-hw + .02, -hd + .005, h - .1), (hw - .02, -hd + .02, h - .05), "#c3ccd1", "metal", m.pick(.002, 0.))
    if m.hero:
        for k in range(23):
            x = -hw + .1 + k * (w - .2) / 22
            m.bolt(Vector((x, -hd + .005, h - .075)), Vector((0., -1., 0.)), ZINC, .9)
    m.solid((-inner, -hd, head), (inner, hd, h))


def lamination(m: Model, x: float, y0: float, y1: float, z0: float, z1: float) -> None:
    shift = m.rng.uniform(0., .003)
    m.slab((-x, y0 + shift, z0), (x, y1, z1), "#1c2125", "rubber", .0025, bow=.0018, rough=.0008, dents=2,
           dent_depth=.004, step=.02, inward=Vector((0., 1., 0.)), chips=6)


def dockkit_bumper(m: Model, w: float, d: float, h: float) -> None:
    hw, hd = w / 2, d / 2
    back = .012
    pad = hw - .005
    m.box((-hw, hd - back, 0.), (hw, hd, h), STEEL_DARK, "paint", m.pick(.002, 0.))
    m.box((-hw, -hd + .004, 0.), (hw, hd - back, .01), STEEL_DARK, "paint", m.pick(.002, 0.))
    top = h - .07
    m.box((-hw, -hd + .004, top), (hw, hd - back, top + .01), STEEL_DARK, "paint", m.pick(.002, 0.))
    m.box((-hw, hd - back - .01, top + .01), (hw, hd - back, h), STEEL_DARK, "paint", m.pick(.002, 0.))
    count = int((top - .01) / .0127)
    pitch = (top - .01) / count
    for k in range(count):
        lamination(m, pad, -hd, hd - back, .01 + k * pitch, .01 + (k + 1) * pitch - .0004)
    m.box((-pad + .01, -hd + .02, .01), (pad - .01, hd - back, top), "#0f1316", "rubber")
    for x in (-hw * .55, hw * .55):
        m.cylinder((x, -.005, top + .022), "Z", .016, .022, BOLT, "metal", 6, bevel=m.pick(.0012, 0.))
        m.cylinder((x, -.005, top + .04), "Z", .01, .016, shade(BOLT, 1.1), "metal", m.seg(12, 6), top=.008)
        thread(m, Vector((x, -.005, top + .034)), UP, .01, .014, .003)
        if m.hero:
            m.bolt(Vector((x, hd - back - .01, top + .04)), Vector((0., -1., 0.)), BOLT, 1.6)


def chequer(m: Model, x0: float, y0: float, x1: float, y1: float, z: float, pitch: float = .045) -> None:
    if not m.hero:
        return
    top = top_side(z)
    nx, ny = int((x1 - x0) / pitch), int((y1 - y0) / pitch)
    length, width = pitch * .62, pitch * .16
    for i in range(nx):
        for j in range(ny):
            cx, cy = x0 + (i + .5) * (x1 - x0) / nx, y0 + (j + .5) * (y1 - y0) / ny
            a = math.pi / 4 if (i + j) % 2 == 0 else -math.pi / 4
            c, s = math.cos(a), math.sin(a)
            shape = [(-length / 2, 0.), (-length / 2 + width / 2, -width / 2), (length / 2 - width / 2, -width / 2),
                     (length / 2, 0.), (length / 2 - width / 2, width / 2), (-length / 2 + width / 2, width / 2)]
            pts = [(cx + px * c - py * s, cy + px * s + py * c) for px, py in shape]
            m.face_prism(top, pts, -.0016, 0., "#6d7a82", "metal")


def dockkit_leveller(m: Model, w: float, d: float, h: float) -> None:
    hw, hd = w / 2, d / 2
    deck_top, lip_len, curb = .022, .4, .06
    hinge_y = -hd + lip_len
    m.box((-hw, hinge_y, 0.), (hw, hd, .008), "#151b20", "rubber")
    for sx in (-1, 1):
        x0, x1 = sorted((sx * hw, sx * (hw - curb)))
        m.box((x0, hinge_y, 0.), (x1, hd, deck_top), "#3f4a51", "metal", m.pick(.002, 0.))
        s = Side(Vector((0., 0., deck_top)), AXES["Y"], AXES["X"], UP, hd)
        chevrons(m, s, hinge_y + .02, x0 + .006, hd - .08, x1 - .006, 0., .2, BLACK, "hazard", 1.)
        m.plate(s, hinge_y + .02, x0 + .006, hd - .08, x1 - .006, -.0006, 0., HAZARD_YELLOW, "hazard")
    m.box((-hw, hd - .07, 0.), (hw, hd, deck_top), "#3f4a51", "metal", m.pick(.002, 0.))
    deck_x = hw - curb - .018
    m.box((-deck_x, hinge_y + .03, .008), (deck_x, hd - .09, deck_top), "#5b6870", "metal", m.pick(.003, 0.))
    chequer(m, -deck_x + .07, hinge_y + .05, deck_x - .07, hd - .11, deck_top)
    for sx in (-1, 1):
        x0, x1 = sorted((sx * deck_x, sx * (deck_x - .06)))
        s = Side(Vector((0., 0., deck_top)), AXES["Y"], AXES["X"], UP, hd)
        chevrons(m, s, hinge_y + .04, x0, hd - .1, x1, 0., .16, BLACK, "hazard", 1.)
        m.plate(s, hinge_y + .04, x0, hd - .1, x1, -.0006, 0., HAZARD_YELLOW, "hazard")
    lip_x = deck_x - .02
    m.box((-lip_x, -hd + .03, .006), (lip_x, hinge_y - .012, deck_top - .002), "#5b6870", "metal", m.pick(.003, 0.))
    m.prism([(-hd, .006), (-hd + .03, .006), (-hd + .03, deck_top - .002), (-hd, .012)], -lip_x, lip_x, "#5b6870",
            "metal", "X")
    chequer(m, -lip_x + .05, -hd + .05, lip_x - .05, hinge_y - .03, deck_top - .002)
    stripe_side = Side(Vector((0., 0., deck_top - .002)), AXES["X"], AXES["Y"], UP, lip_x)
    chevrons(m, stripe_side, -lip_x + .02, -hd + .035, lip_x - .02, -hd + .09, 0., .16, BLACK, "hazard", .4)
    m.face_prism(stripe_side, rect(-lip_x + .02, -hd + .035, lip_x - .02, -hd + .09), -.0006, 0., HAZARD_YELLOW, "hazard")
    hinge_line(m, -lip_x, lip_x, hinge_y, deck_top - .011, 18)
    hinge_line(m, -deck_x, deck_x, hd - .08, deck_top - .011, 14)
    if m.hero:
        for x in (-deck_x + .2, 0., deck_x - .2):
            m.box((x - .06, hinge_y + .035, deck_top), (x + .06, hinge_y + .06, deck_top + .002), shade(ZINC, .9),
                  "metal", .0008)
        for sx in (-1, 1):
            for k in range(8):
                y = hinge_y + .15 + k * (hd - hinge_y - .3) / 7
                m.screw(Vector((sx * (hw - curb / 2), y, deck_top)), UP)
    m.solid((-hw, -hd, 0.), (hw, hd, deck_top + .012))


def hinge_line(m: Model, x0: float, x1: float, y: float, z: float, knuckles: int) -> None:
    pitch = (x1 - x0) / knuckles
    radius = .011
    for k in range(knuckles):
        a, b = x0 + k * pitch + .003, x0 + (k + 1) * pitch - .003
        m.cylinder(((a + b) / 2, y, z), "X", radius, b - a, "#4e5a61" if k % 2 else "#58646b", "metal", m.seg(16, 6),
                   bevel=m.pick(.0012, 0.))
    if m.hero:
        for x in (x0 - .004, x1 + .004):
            m.cylinder((x, y, z), "X", radius * .45, .008, shade(ZINC, .8), "metal", 10)


COLUMN_STRETCH = ((1., 1., .87), (1., 1., 1.15))
FIXED = ((1., 1., 1.), (1., 1., 1.))


def tiled(w: float, d: float, joins: list[str], profile: str) -> dict[str, object]:
    return {"pitch": [w, d], "joins": joins, "profile": profile}


def run(pitch: float) -> dict[str, object]:
    return {"axis": "w", "pitch": pitch, "start": None, "end": None}


SLAB_RULE = tiled(4., 4., ["-x", "+x", "-z", "+z"], "slab")
LINE_RULE = tiled(2., .1, ["-x", "+x"], "mark_line")
SPECS = (
    Spec("column_steel_h", "obstacle", "warehouse", (.7, .7, 6.), h_column, "column", "steel_column", "h_section_guard",
         options=(("code", "B4"),)),
    Spec("column_concrete", "obstacle", "warehouse", (.52, .52, 6.), concrete_column, "column", "concrete_column",
         "corner_guards", options=(("code", "C12"),)),
    Spec("column_steel_round", "structure", "warehouse", (.78, .78, 6.), round_column, "column", "steel_column",
         "round_ring_guard", stretch=COLUMN_STRETCH, options=(("code", "D7"),)),
    Spec("slab_concrete", "module", "warehouse", (4., 4., .02), slab, None, "floor_slab", "power_floated",
         FIXED, dirt=0., module=SLAB_RULE, options=(("stains", 3), ("cracks", 2))),
    Spec("slab_concrete_stained", "module", "warehouse", (4., 4., .02), slab, None, "floor_slab", "oil_and_tyres",
         FIXED, dirt=0., module=SLAB_RULE, options=(("tone", "#8d9292"), ("stains", 9), ("tyres", 3), ("cracks", 3))),
    Spec("slab_concrete_patched", "module", "warehouse", (4., 4., .02), slab, None, "floor_slab", "patch_repair",
         FIXED, dirt=0., module=SLAB_RULE, options=(("tone", "#9ba09f"), ("stains", 4), ("patch", True),
                                                    ("cracks", 5))),
    Spec("mark_line_yellow", "module", "warehouse", (2., .1, .003), mark_line, None, "floor_marking", "lane_yellow",
         FIXED, dirt=0., repeat=run(2.), module=LINE_RULE),
    Spec("mark_line_dashed", "module", "warehouse", (2., .1, .003), mark_line, None, "floor_marking", "lane_dashed",
         FIXED, dirt=0., repeat=run(2.), module=LINE_RULE, options=(("color", LINE_WHITE), ("dash", 1.))),
    Spec("mark_bay_corner", "module", "warehouse", (.6, .6, .003), mark_bay_corner, None, "floor_marking",
         "bay_corner", FIXED, dirt=0., module=tiled(.6, .6, [], "mark_bay_corner")),
    Spec("mark_crossing", "module", "warehouse", (1., 3., .003), mark_crossing, None, "floor_marking",
         "pedestrian_crossing", FIXED, dirt=0., repeat=run(1.), module=tiled(1., 3., ["-x", "+x"], "mark_crossing")),
    Spec("mark_arrow", "module", "warehouse", (.6, 1.2, .003), mark_arrow, None, "floor_marking", "direction_arrow",
         FIXED, dirt=0., module=tiled(.6, 1.2, [], "mark_arrow")),
    Spec("kerb_segment", "module", "yard", (1., .15, .15), kerb, None, "kerb", "painted_segment", FIXED, dirt=.06,
         repeat=run(1.), module=tiled(1., .15, ["-x", "+x"], "kerb")),
    Spec("kerb_corner", "module", "yard", (.15, .15, .15), kerb_corner, None, "kerb", "external_corner", FIXED,
         dirt=.06, module=tiled(.15, .15, ["+x", "-z"], "kerb")),
    Spec("drain_slot", "module", "yard", (1., .2, .02), drain_slot, None, "floor_drain", "slot_grating", FIXED,
         dirt=0., repeat=run(1.), module=tiled(1., .2, ["-x", "+x"], "drain_slot")),
    Spec("drain_round", "module", "workshop", (.36, .36, .02), drain_round, None, "floor_drain", "round_grate",
         FIXED, dirt=0., module=tiled(.36, .36, [], "drain_round")),
    Spec("roof_truss_bay", "structure", "warehouse", (6., 12., 7.8), roof_truss_bay, None, "roof_truss", "bay",
         FIXED, dirt=0., repeat={"axis": "w", "pitch": 6., "start": "roof_truss_start", "end": "roof_truss_end"}),
    Spec("roof_truss_start", "structure", "warehouse", (6., 12., 7.8), roof_truss_bay, None, "roof_truss",
         "run_start", FIXED, dirt=0., options=(("purlins", "start"),),
         repeat={"axis": "w", "pitch": 6., "start": None, "end": None}),
    Spec("roof_truss_end", "structure", "warehouse", (6., 12., 7.8), roof_truss_bay, None, "roof_truss", "run_end",
         FIXED, dirt=0., options=(("purlins", "end"),), repeat={"axis": "w", "pitch": 6., "start": None, "end": None}),
    Spec("dockkit_leveller", "structure", "dock", (2., 2.9, .04), dockkit_leveller, None, "dock_leveller",
         "hinged_lip", FIXED, dirt=0.),
    Spec("dockkit_bumper", "obstacle", "dock", (.28, .16, .62), dockkit_bumper, None, "dock_bumper", "laminated",
         dirt=.1),
    Spec("dockkit_shelter", "structure", "dock", (3.4, .6, 3.6), dockkit_shelter, None, "dock_shelter", "curtain",
         FIXED, dirt=.12),
)
