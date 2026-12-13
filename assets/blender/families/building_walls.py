"""Industrial cladding envelope: wall sections, corners, end caps, doorways and roller-door bays."""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Callable

import bmesh
from mathutils import Matrix, Vector

from minimac_kit import (BLACK, CHROME, HAZARD_YELLOW, INK, RUBBER, TEAL, WHITE, ZINC, Model, Side, Spec,
                         box_sides, shade)

HALF = .125
LIMIT = .1246
HEIGHT = 4.
PLINTH = 1.2
COURSE = .2
BLOCK = .4
GAP = .005
SKIN = .03
PAN = -.0895
CROWN = -.1195
GAUGE = .0015
RIB = .25
SHEET_LO, SHEET_HI = 1.215, 3.86
CAP_LO = 3.85
RAILS = (1.38, 2.6, 3.72)
FLANGE = .065
RAIL_BACK = PAN + GAUGE + .0005
KICK = .38
OUT, BACK, UP = Vector((0., -1., 0.)), Vector((0., 1., 0.)), Vector((0., 0., 1.))
SWAP = Matrix(((0., 1., 0., 0.), (1., 0., 0., 0.), (0., 0., 1., 0.), (0., 0., 0., 1.)))
FLIP = Matrix.Diagonal((1., -1., 1., 1.))
PROFILE = ((0., CROWN), (.016, CROWN), (.046, PAN), (.204, PAN), (.234, CROWN), (RIB, CROWN))
MINOR = ((.073, PAN), (.079, PAN - .004), (.091, PAN - .004), (.097, PAN), (.153, PAN), (.159, PAN - .004),
         (.171, PAN - .004), (.177, PAN))
FIX_ROWS = ((1.25, 2), (1.4125, 1), (2.6325, 2), (3.7525, 1))
STITCH_ROWS = (1.55, 2.0, 2.45, 2.95, 3.4)
FRAME_INK = "#2b3740"
GLASS = "#5f8396"
STRETCH = ((.87, .87, .87), (1.15, 1.15, 1.15))

Reach = Callable[[float, float], float]
Stops = Callable[[int], float]


@dataclass(frozen=True)
class Scheme:
    cladding: str
    trim: str = TEAL
    backing: str = "#c4cdd2"
    blocks: tuple[str, ...] = ("#8c8f8b", "#80847f", "#979a95", "#878b86", "#9fa19c")
    mortar: str = "#5c5f5c"
    coping: str = "#a3a5a0"
    rail: str = ZINC


SCHEMES = {"slate": Scheme("#465e70"), "steel": Scheme("#344655"), "teal": Scheme("#465e70", trim="#1f8f82")}


@dataclass(frozen=True)
class Opening:
    x0: float
    x1: float
    z0: float
    z1: float


@dataclass(frozen=True)
class Strip:
    y0: float
    y1: float
    z0: float
    z1: float
    color: str
    part: str
    bevel: float = 0.


def free(lo: float, hi: float, blocked: list[tuple[float, float]]) -> list[tuple[float, float]]:
    out: list[tuple[float, float]] = []
    start = lo
    for a, b in sorted(blocked):
        if a > start:
            out.append((start, min(a, hi)))
        start = max(start, b)
        if start >= hi:
            break
    if start < hi:
        out.append((start, hi))
    return [(a, b) for a, b in out if b - a > 1e-6]


def spans(x0: float, x1: float, z0: float, z1: float, openings: tuple[Opening, ...]) -> list[tuple[float, float]]:
    return free(x0, x1, [(o.x0, o.x1) for o in openings if o.z0 < z1 and o.z1 > z0])


def rects(x0: float, x1: float, z0: float, z1: float,
          openings: tuple[Opening, ...]) -> list[tuple[float, float, float, float]]:
    xs = sorted(dict.fromkeys([x0, x1] + [v for o in openings for v in (o.x0, o.x1) if x0 < v < x1]))
    merged: list[tuple[float, float, tuple[tuple[float, float], ...]]] = []
    for a, b in zip(xs, xs[1:]):
        mid = (a + b) / 2
        rows = tuple(free(z0, z1, [(o.z0, o.z1) for o in openings if o.x0 < mid < o.x1]))
        if merged and merged[-1][2] == rows:
            merged[-1] = (merged[-1][0], b, rows)
        else:
            merged.append((a, b, rows))
    return [(a, b, lo, hi) for a, b, rows in merged for lo, hi in rows if hi - lo > .03 and b - a > .03]


def rail_strips(zc: float, color: str) -> list[Strip]:
    return [Strip(RAIL_BACK, .1215, zc - .001, zc + .001, color, "galvanised"),
            Strip(RAIL_BACK, RAIL_BACK + .002, zc, zc + FLANGE, color, "galvanised"),
            Strip(RAIL_BACK, RAIL_BACK + .018, zc + FLANGE - .002, zc + FLANGE, color, "galvanised"),
            Strip(.1195, .1215, zc - FLANGE, zc, color, "galvanised"),
            Strip(.1035, .1215, zc - FLANGE, zc - FLANGE + .002, color, "galvanised")]


def strips(s: Scheme) -> list[Strip]:
    out = [Strip(-.117, .117, 0., PLINTH, s.mortar, "concrete"),
           Strip(-.12, .12, .198, .202, "#1c1f22", "rubber"),
           Strip(-.086, LIMIT, PLINTH, 1.24, s.coping, "concrete", .004),
           Strip(-LIMIT, -.086, PLINTH, PLINTH + GAUGE, s.trim, "paint"),
           Strip(-LIMIT, -LIMIT + GAUGE, 1.17, PLINTH + GAUGE, s.trim, "paint"),
           Strip(-.0875, -.086, PLINTH, 1.3, s.trim, "paint"),
           Strip(-LIMIT, LIMIT, HEIGHT - GAUGE, HEIGHT, s.trim, "paint"),
           Strip(-LIMIT, -LIMIT + GAUGE, CAP_LO, HEIGHT, s.trim, "paint"),
           Strip(LIMIT - GAUGE, LIMIT, CAP_LO, HEIGHT, s.trim, "paint"),
           Strip(-LIMIT, -LIMIT + .012, CAP_LO, CAP_LO + GAUGE, s.trim, "paint"),
           Strip(LIMIT - .012, LIMIT, CAP_LO, CAP_LO + GAUGE, s.trim, "paint")]
    for zc in RAILS:
        out += rail_strips(zc, s.rail)
    return out


def period(hero: bool) -> list[tuple[float, float]]:
    return list(PROFILE[:3]) + (list(MINOR) if hero else []) + list(PROFILE[3:])


def depth_at(u: float, pts: list[tuple[float, float]]) -> float:
    for (u0, y0), (u1, y1) in zip(pts, pts[1:]):
        if u0 - 1e-9 <= u <= u1 + 1e-9:
            return y0 if u1 - u0 < 1e-9 else y0 + (y1 - y0) * min(1., max(0., (u - u0) / (u1 - u0)))
    return CROWN


def profile(xa: float, xb: float, origin: float, hero: bool) -> list[tuple[float, float]]:
    pts = period(hero)
    out = [(xa, depth_at((xa - origin) % RIB, pts))]
    k = math.floor((xa - origin) / RIB)
    while origin + k * RIB < xb:
        for u, y in pts:
            x = origin + k * RIB + u
            if xa + 1e-6 < x < xb - 1e-6 and x > out[-1][0] + 1e-6:
                out.append((x, y))
        k += 1
    out.append((xb, depth_at((xb - origin) % RIB, pts)))
    return out


def extrude(m: Model, ring: list[tuple[float, float]], z0: float, z1: float, color: str, part: str,
            back: str | None = None, crown: bool = False) -> None:
    piece = bmesh.new()
    low = [piece.verts.new((x, y, z0)) for x, y in ring]
    high = [piece.verts.new((x, y, z1)) for x, y in ring]
    piece.faces.new(low)
    piece.faces.new(high)
    for i in range(len(ring)):
        j = (i + 1) % len(ring)
        piece.faces.new((low[i], low[j], high[j], high[i]))
    bmesh.ops.recalc_face_normals(piece, faces=list(piece.faces))
    piece.normal_update()
    alt = {f: (back, part) for f in piece.faces if back is not None and f.normal.y > .05}
    edges = [f for f in piece.faces if crown and f.normal.y < -.99 and f.calc_center_median().y < CROWN + .001]
    m.merge(piece, color, part, edges, alt)


def sheet(m: Model, xa: float, xb: float, za: float, zb: float, origin: float, s: Scheme) -> None:
    if m.far:
        m.box((xa, CROWN, za), (xb, PAN + GAUGE, zb), s.cladding, "paint")
        return
    front = profile(xa, xb, origin, m.hero)
    ring = front + [(x, y + GAUGE) for x, y in reversed(front)]
    extrude(m, ring, za, zb, s.cladding, "paint", s.backing, m.hero)


def block_color(s: Scheme, lo: tuple[float, float, float]) -> str:
    return s.blocks[(round(lo[0] * 1000) * 7 + round(lo[2] * 1000) * 13 + round(lo[1] * 1000) * 3) % len(s.blocks)]


def block(m: Model, lo: tuple[float, float, float], hi: tuple[float, float, float], side: int, s: Scheme,
          normal: Vector | None = None) -> None:
    color = block_color(s, lo)
    if not m.hero:
        m.box(lo, hi, color, "masonry")
        return
    inward = normal if normal is not None else Vector((0., -side, 0.))
    if side < 0:
        m.slab(lo, hi, color, "masonry", .006, rough=.0016, dents=m.rng.randrange(0, 2), dent_depth=.004, step=.045,
               inward=inward, chips=4)
    else:
        m.slab(lo, hi, color, "masonry", .005, rough=.001, step=.07, inward=inward, chips=2)


def course_y(side: int, k: int, outer_top: bool = True) -> tuple[float, float]:
    if side < 0:
        return -HALF + (.0025 if k == 5 and outer_top else 0.), -HALF + SKIN
    return HALF - SKIN, HALF


def blockwork(m: Model, x0: float, x1: float, openings: tuple[Opening, ...], s: Scheme, side: int,
              stops: Stops | None) -> None:
    for k in (range(6) if side < 0 else range(2, 6)):
        z0, z1 = k * COURSE + GAP, (k + 1) * COURSE - GAP
        y0, y1 = course_y(side, k)
        offset = x0 + (k % 2) * BLOCK / 2
        for a, b in spans(x0, x1, z0, z1, openings):
            start = a + GAP
            end = stops(k) if stops is not None and b >= x1 - 1e-9 else b - GAP
            n = math.floor((start - offset) / BLOCK)
            while offset + n * BLOCK + GAP < end:
                lo = max(start, offset + n * BLOCK + GAP)
                hi = min(end, offset + (n + 1) * BLOCK - GAP)
                if hi - lo > .02:
                    block(m, (lo, y0, z0), (hi, y1, z1), side, s)
                n += 1


def tek(m: Model, x: float, z: float, y: float, color: str) -> None:
    p = Vector((x, y, z))
    m.cylinder(p + OUT * .001, OUT, .0085, .002, RUBBER, "rubber", 12)
    m.cylinder(p + OUT * .0025, OUT, .0078, .001, ZINC, "metal", 12)
    m.cylinder(p + OUT * .0053, OUT, .0055, .0046, color, "metal", 6, bevel=.0006)


def stitch(m: Model, point: Vector, normal: Vector, color: str) -> None:
    m.cylinder(point + normal * .0006, normal, .0058, .0012, RUBBER, "rubber", 10)
    m.cylinder(point + normal * .0024, normal, .0038, .0024, color, "metal", 6)


def fixings(m: Model, x0: float, sheets: list[tuple[float, float, float, float]], s: Scheme) -> None:
    for a, b, za, zb in sheets:
        k = math.ceil((a - x0 - RIB / 2) / RIB - 1e-6)
        while x0 + RIB / 2 + k * RIB < b - .01:
            x = x0 + RIB / 2 + k * RIB
            for z, every in FIX_ROWS:
                if x > a + .01 and za + .02 < z < zb - .02 and k % every == 0:
                    tek(m, x, z, PAN, s.cladding)
            k += 1
        n = math.ceil((a - x0) / 1. - 1e-6)
        while x0 + n < b - .03:
            x = x0 + n + .008
            if x > a + .005:
                for z in STITCH_ROWS:
                    if za + .04 < z < zb - .04:
                        stitch(m, Vector((x, CROWN, z)), OUT, s.cladding)
            n += 1


def fillers(m: Model, x0: float, sheets: list[tuple[float, float, float, float]]) -> None:
    for a, b, za, zb in sheets:
        bands = [(za, za + .025)] if abs(za - SHEET_LO) < 1e-6 else []
        bands += [(zb - .025, zb)] if abs(zb - SHEET_HI) < 1e-6 else []
        k = math.floor((a - x0) / RIB)
        while x0 + k * RIB < b + RIB:
            c = x0 + k * RIB
            lo, hi = max(c - .046, a + .002), min(c + .046, b - .002)
            if hi - lo > .006:
                curve = [(x, y + GAUGE) for x, y in profile(lo, hi, x0, False)]
                ring = curve + [(hi, PAN + GAUGE), (lo, PAN + GAUGE)]
                ring = distinct(ring)
                for z0, z1 in bands:
                    m.prism(ring, z0, z1, "#15191c", "rubber")
            k += 1


def distinct(ring: list[tuple[float, float]]) -> list[tuple[float, float]]:
    out: list[tuple[float, float]] = []
    for p in ring:
        if not out or abs(p[0] - out[-1][0]) + abs(p[1] - out[-1][1]) > 1e-6:
            out.append(p)
    if len(out) > 2 and abs(out[0][0] - out[-1][0]) + abs(out[0][1] - out[-1][1]) < 1e-6:
        out.pop()
    return out


def sag_rods(m: Model, x0: float, x1: float, openings: tuple[Opening, ...]) -> None:
    for lo, hi in zip(RAILS, RAILS[1:]):
        n = 0
        while x0 + .5 + n < x1 - .1:
            x = x0 + .5 + n
            if any(a + .05 < x < b - .05 for a, b in spans(x0, x1, lo, hi, openings)):
                m.rod((x, .015, lo + .001), (x, .015, hi - .001), .005, ZINC, "galvanised", 8)
                for z, sign in ((lo + .001, 1.), (hi - .001, -1.)):
                    m.cylinder((x, .015, z + sign * .005), "Z", .009, .008, BLACK, "metal", 6, bevel=.0008)
                    m.cylinder((x, .015, z + sign * .0105), "Z", .011, .002, ZINC, "metal", 12)
            n += 1


def kick_plates(m: Model, x0: float, x1: float, openings: tuple[Opening, ...], end: float | None = None) -> None:
    for a, b in spans(x0, x1, .015, KICK, openings):
        lo, hi = a + .003, (end if end is not None and b >= x1 - 1e-9 else b - .003)
        m.box((lo, .119, .015), (hi, .1215, KICK), ZINC, "galvanised", m.pick(.0012, 0.))
        m.box((lo, .113, KICK - .004), (hi, .1215, KICK), shade(ZINC, .9), "galvanised")
        if m.hero:
            n = math.ceil((lo - x0 - .2) / BLOCK)
            while x0 + .2 + n * BLOCK < hi - .03:
                x = x0 + .2 + n * BLOCK
                if x > lo + .03:
                    for z in (.07, .32):
                        m.cylinder((x, .1222, z), BACK, .0085, .0014, ZINC, "metal", 12)
                        m.cylinder((x, .1237, z), BACK, .0062, .0016, shade(ZINC, .85), "metal", 10, top=.004)
                n += 1


def envelope(m: Model, x0: float, x1: float, openings: tuple[Opening, ...], s: Scheme, ends: Reach | None = None,
             faces: tuple[int, ...] = (-1, 1), stops: Stops | None = None) -> None:
    def reach(b: float, y0: float, y1: float) -> float:
        return (ends(y0, y1) if ends is not None else x1) if b >= x1 - 1e-9 else b

    if m.far:
        far_envelope(m, x0, x1, openings, s, reach)
        return
    for strip in strips(s):
        for a, b in spans(x0, x1, strip.z0, strip.z1, openings):
            m.box((a, strip.y0, strip.z0), (reach(b, strip.y0, strip.y1), strip.y1, strip.z1), strip.color, strip.part,
                  strip.bevel)
    sheets = [(a, reach(b, CROWN, PAN + GAUGE), za, zb) for a, b, za, zb in rects(x0, x1, SHEET_LO, SHEET_HI, openings)]
    for a, b, za, zb in sheets:
        sheet(m, a, b, za, zb, x0, s)
    for side in faces:
        blockwork(m, x0, x1, openings, s, side, stops)
    if 1 in faces:
        kick_plates(m, x0, x1, openings, x1 if ends is not None else None)
    if m.hero:
        if -1 in faces:
            fixings(m, x0, sheets, s)
        fillers(m, x0, sheets)
        if 1 in faces:
            sag_rods(m, x0, x1, openings)


def far_envelope(m: Model, x0: float, x1: float, openings: tuple[Opening, ...], s: Scheme,
                 reach: Callable[[float, float, float], float]) -> None:
    for a, b in spans(x0, x1, 0., PLINTH, openings):
        m.box((a, -.117, 0.), (reach(b, -.117, .117), .117, PLINTH), s.blocks[0], "masonry")
    for a, b, za, zb in rects(x0, x1, SHEET_LO, SHEET_HI, openings):
        m.box((a, CROWN, za), (reach(b, CROWN, PAN + GAUGE), PAN + GAUGE, zb), s.cladding, "paint")
    m.box((x0, -LIMIT, CAP_LO), (reach(x1, -LIMIT, LIMIT), LIMIT, HEIGHT), s.trim, "paint")


def graft(m: Model, sub: Model, matrix: Matrix) -> None:
    flip = matrix.to_3x3().determinant() < 0
    sub.bm.verts.index_update()
    verts = [m.bm.verts.new(matrix @ v.co) for v in sub.bm.verts]
    for face in sub.bm.faces:
        loop = [verts[v.index] for v in face.verts]
        if flip:
            loop.reverse()
        made = m.bm.faces.new(loop)
        part, color = sub.keys[face.material_index]
        made.material_index = m.slot(color, part)
        made.smooth = False
        made[m.piece_layer] = m.pieces + face[sub.piece_layer]
        made[m.edge_layer] = face[sub.edge_layer]
    m.pieces += sub.pieces
    sub.bm.free()


def full_solid(m: Model, w: float, d: float, h: float) -> None:
    m.solid((-w / 2, -d / 2, 0.), (w / 2, d / 2, h))


def wall_plain(m: Model, w: float, d: float, h: float, scheme: str = "slate") -> None:
    envelope(m, -w / 2, w / 2, (), SCHEMES[scheme])
    full_solid(m, w, d, h)


def corner_stops(lead: int, outer: bool) -> Stops:
    def stop(k: int) -> float:
        if (k + lead) % 2 == 0:
            return HALF - (.0025 if outer and k == 5 else 0.)
        return HALF - SKIN - .002
    return stop


def wall_corner(m: Model, w: float, d: float, h: float, outer: bool = False, scheme: str = "slate") -> None:
    s = SCHEMES[scheme]
    base = FLIP if outer else Matrix.Identity(4)
    ends: Reach = (lambda y0, y1: -y0) if outer else (lambda y0, y1: y1)
    for turn, lead in ((Matrix.Identity(4), 0), (SWAP, 1)):
        sub = Model(m.detail, m.dirt, m.skip, m.rng.randrange(1 << 30))
        envelope(sub, -HALF, HALF, (), s, ends, (-1,) if outer else (1,), corner_stops(lead, outer))
        graft(m, sub, turn @ base)
    if not m.far:
        (outer_trim if outer else inner_trim)(m, s)
    full_solid(m, w, d, h)


def outer_trim(m: Model, s: Scheme) -> None:
    lo, hi = SHEET_LO - .005, SHEET_HI - .005
    face = -CROWN
    m.box((.015, face, lo), (face + GAUGE, face + GAUGE, hi), s.trim, "paint", m.pick(.0006, 0.))
    m.box((face, .015, lo), (face + GAUGE, face + GAUGE, hi), s.trim, "paint", m.pick(.0006, 0.))
    if m.hero:
        m.box((face - .002, face - .002, lo), (face + GAUGE, face + GAUGE, hi), shade(s.trim, .85), "paint")
        for z in STITCH_ROWS + (1.3, 3.75):
            stitch(m, Vector((.06, face + GAUGE, z)), BACK, s.trim)
            stitch(m, Vector((face + GAUGE, .06, z)), Vector((1., 0., 0.)), s.trim)


def inner_trim(m: Model, s: Scheme) -> None:
    lo, hi = 1.245, CAP_LO - .004
    m.box((.05, .1215, lo), (HALF, HALF, hi), s.rail, "galvanised")
    m.box((.1215, .05, lo), (HALF, HALF, hi), s.rail, "galvanised")
    if m.hero:
        m.box((.1185, .1185, lo), (HALF, HALF, hi), shade(s.rail, .85), "galvanised")


def wall_end_cap(m: Model, w: float, d: float, h: float, scheme: str = "slate") -> None:
    s = SCHEMES[scheme]
    x0, x1 = -w / 2, w / 2

    def stop(k: int) -> float:
        return x1 - (.0025 if k == 5 else 0.) if k % 2 == 0 else x1 - SKIN - .002

    envelope(m, x0, x1, (), s, lambda y0, y1: x1 - GAUGE, stops=stop)
    if not m.far:
        end_blocks(m, x1, s)
        verge(m, x1, s)
    full_solid(m, w, d, h)


def end_blocks(m: Model, x1: float, s: Scheme) -> None:
    for k in range(6):
        z0, z1 = k * COURSE + GAP, (k + 1) * COURSE - GAP
        top = .0025 if k == 5 else 0.
        y0, y1 = (-HALF + SKIN + .002, HALF - SKIN - .002) if k % 2 == 0 else (-HALF + top, HALF)
        if k < 2:
            y1 = HALF
        block(m, (x1 - SKIN, y0, z0), (x1 - top, y1, z1), 1, s, Vector((-1., 0., 0.)))


def verge(m: Model, x1: float, s: Scheme) -> None:
    lo, hi = PLINTH + GAUGE, CAP_LO
    m.box((x1 - GAUGE, -.121, lo), (x1, .1225, hi), s.trim, "paint")
    m.box((x1 - .028, -.121, lo), (x1, CROWN, hi), s.trim, "paint", m.pick(.0006, 0.))
    m.box((x1 - .07, .1215, lo), (x1, .1235, hi), s.trim, "paint", m.pick(.0006, 0.))
    m.box((x1 - GAUGE, -LIMIT, CAP_LO), (x1, LIMIT, HEIGHT), s.trim, "paint")
    if m.hero:
        for z in STITCH_ROWS + (1.3, 3.75):
            stitch(m, Vector((x1 - .014, -.121, z)), OUT, s.trim)
        for z in (1.6, 2.6, 3.6):
            m.box((x1 - .003, -.05, z - .03), (x1, .05, z + .03), shade(s.trim, .8), "paint")


DOOR = "#5b7a8f"
LEAF_CORE = "#1d262d"
GREEN = "#2e9e5b"
PVC = "#9dbdca"
ALUMINIUM = "#a9b3b8"
FW = .055
LEAF_FACE = .09


def front_side() -> Side:
    return box_sides(1., .25, HEIGHT)["front"]


def back_side() -> Side:
    return box_sides(1., .25, HEIGHT)["back"]


def span_x(edge: float, sign: float, a: float, b: float) -> tuple[float, float]:
    return min(edge + sign * a, edge + sign * b), max(edge + sign * a, edge + sign * b)


def flashing_trims(m: Model, o: Opening, s: Scheme, head: bool = True, sides: bool = True) -> None:
    lo = max(o.z0 - .045, SHEET_LO)
    if sides:
        for edge, sign in ((o.x0, -1.), (o.x1, 1.)):
            a, b = span_x(edge, sign, 0., .05)
            m.box((a, -.121, lo), (b, CROWN, o.z1 + .085), s.trim, "paint", m.pick(.0006, 0.))
            if m.hero:
                z = lo + .12
                while z < o.z1:
                    stitch(m, Vector((edge + sign * .025, -.121, z)), OUT, s.trim)
                    z += .35
    if head:
        m.box((o.x0 - .05, -.121, o.z1), (o.x1 + .05, CROWN, o.z1 + .085), s.trim, "paint", m.pick(.0006, 0.))
        m.box((o.x0 - .05, -.1235, o.z1 - .012), (o.x1 + .05, -.121, o.z1 + .006), shade(s.trim, .9), "paint")
        if m.hero:
            x = o.x0 + .1
            while x < o.x1 - .05:
                stitch(m, Vector((x, -.121, o.z1 + .05)), OUT, s.trim)
                x += .3


def trimmers(m: Model, o: Opening, s: Scheme, z_lo: float, z_hi: float) -> None:
    depth = .08
    for edge, sign in ((o.x0, -1.), (o.x1, 1.)):
        a, b = span_x(edge, sign, 0., .07)
        w0, w1 = span_x(edge, sign, 0., .002)
        m.box((a, RAIL_BACK, z_lo), (b, RAIL_BACK + .002, z_hi), s.rail, "galvanised")
        m.box((w0, RAIL_BACK, z_lo), (w1, depth, z_hi), s.rail, "galvanised")
        m.box((a, depth - .002, z_lo), (b, depth, z_hi), s.rail, "galvanised")
        if m.hero:
            for z in (z_lo + .03, z_hi - .03):
                m.bolt(Vector(((a + b) / 2, depth, z)), BACK, size=.9)
    for z0, z1, web in ((o.z0 - .07, o.z0, o.z0 - .002), (o.z1, o.z1 + .07, o.z1)):
        if z0 < z_lo - 1e-6 or z1 > z_hi + 1e-6:
            continue
        m.box((o.x0, RAIL_BACK, z0), (o.x1, RAIL_BACK + .002, z1), s.rail, "galvanised")
        m.box((o.x0, RAIL_BACK, web), (o.x1, depth, web + .002), s.rail, "galvanised")
        m.box((o.x0, depth - .002, z0), (o.x1, depth, z1), s.rail, "galvanised")


def glazing(m: Model, x0: float, x1: float, z0: float, z1: float) -> None:
    if not m.hero:
        m.box((x0, -.04, z0), (x1, -.03, z1), GLASS, "glass")
        return
    for y0, y1 in ((-.046, -.04), (-.03, -.024)):
        m.box((x0, y0, z0), (x1, y1, z1), GLASS, "glass")
    for a, b, c, d in ((x0, x1, z0, z0 + .009), (x0, x1, z1 - .009, z1), (x0, x0 + .009, z0, z1),
                       (x1 - .009, x1, z0, z1)):
        m.box((a, -.04, c), (b, -.03, d), ZINC, "metal")
        m.box((a, -.052, c), (b, -.046, d), BLACK, "rubber", .0015)
        m.box((a, -.024, c), (b, -.012, d), FRAME_INK, "paint", .002)


def window(m: Model, o: Opening, panes: int, s: Scheme) -> None:
    if m.far:
        m.box((o.x0, -.07, o.z0), (o.x1, 0., o.z1), GLASS, "glass")
        return
    t, mull = .06, .05
    bev = m.pick(.002, 0.)
    for a, b, c, d in ((o.x0, o.x0 + t, o.z0, o.z1), (o.x1 - t, o.x1, o.z0, o.z1),
                       (o.x0 + t, o.x1 - t, o.z0, o.z0 + t), (o.x0 + t, o.x1 - t, o.z1 - t, o.z1)):
        m.box((a, -.07, c), (b, 0., d), FRAME_INK, "paint", bev)
    inner = o.x1 - o.x0 - 2 * t
    pane = (inner - (panes - 1) * mull) / panes
    for i in range(panes):
        px0 = o.x0 + t + i * (pane + mull)
        glazing(m, px0 - .008, px0 + pane + .008, o.z0 + t - .008, o.z1 - t + .008)
        if i < panes - 1:
            m.box((px0 + pane, -.074, o.z0 + t), (px0 + pane + mull, .0, o.z1 - t), FRAME_INK, "paint", bev)
        if m.hero and i == panes // 2:
            sash(m, px0, px0 + pane, o.z0 + t, o.z1 - t)
    m.prism([(-.07, o.z0), (-.1235, o.z0 - .02), (-.1235, o.z0 - .045), (-.122, o.z0 - .045), (-.122, o.z0 - .025),
             (-.07, o.z0 - .006)], o.x0 - .04, o.x1 + .04, s.trim, "paint", axis="X")
    for a, b in ((o.x0, o.x0 + GAUGE), (o.x1 - GAUGE, o.x1)):
        m.box((a, -.121, o.z0), (b, -.07, o.z1), s.trim, "paint")
    m.box((o.x0, -.121, o.z1 - GAUGE), (o.x1, -.07, o.z1), s.trim, "paint")
    flashing_trims(m, o, s)
    m.box((o.x0, 0., o.z0 - .018), (o.x1, .095, o.z0), "#d9dfe2", "plastic", m.pick(.003, 0.))
    trimmers(m, o, s, RAILS[0] + .001, RAILS[1] - .001)
    if m.hero:
        for a, b in ((o.x0 - .04, o.x0 - .038), (o.x1 + .038, o.x1 + .04)):
            m.box((a, -.1235, o.z0 - .045), (b, -.07, o.z0 + .002), shade(s.trim, .85), "paint")


def sash(m: Model, x0: float, x1: float, z0: float, z1: float) -> None:
    for a, b, c, d in ((x0, x1, z0, z0 + .03), (x0, x1, z1 - .03, z1), (x0, x0 + .03, z0, z1), (x1 - .03, x1, z0, z1)):
        m.box((a, -.082, c), (b, -.066, d), shade(FRAME_INK, 1.15), "paint", .002)
        m.box((a, -.01, c), (b, .006, d), shade(FRAME_INK, 1.15), "paint", .002)
    cx = (x0 + x1) / 2
    m.box((cx - .025, .006, z0 + .01), (cx + .025, .016, z0 + .05), shade(FRAME_INK, .8), "paint", .002)
    m.box((cx - .008, .016, z0 + .02), (cx + .008, .03, z0 + .03), CHROME, "metal", .002)
    m.box((cx - .07, .024, z0 + .016), (cx + .008, .032, z0 + .034), CHROME, "metal", .002)
    for x in (x0 + .015, x1 - .015):
        m.box((x - .006, .006, z1 - .2), (x + .006, .012, z1 - .04), ZINC, "metal")


def wall_window(m: Model, w: float, d: float, h: float, scheme: str = "slate", half: float = .75,
                panes: int = 2) -> None:
    s = SCHEMES[scheme]
    o = Opening(-half, half, 1.55, 2.45)
    envelope(m, -w / 2, w / 2, (o,), s)
    window(m, o, panes, s)
    full_solid(m, w, d, h)


def wall_vent(m: Model, w: float, d: float, h: float, scheme: str = "slate", blades: int = 9) -> None:
    s = SCHEMES[scheme]
    half = .5 if w >= 2 else .25
    o = Opening(-half, half, 2.78, 3.5)
    envelope(m, -w / 2, w / 2, (o,), s)
    if not m.far:
        louvre_unit(m, o, s, blades, w)
    full_solid(m, w, d, h)


def louvre_unit(m: Model, o: Opening, s: Scheme, blades: int, w: float) -> None:
    side = front_side()
    m.louvres(side, o.x0 + .005, o.z0 + .005, o.x1 - .005, o.z1 - .005, .03, blades, s.trim, shade(s.cladding, 1.2))
    for a, b, c, dd in ((o.x0 - .045, o.x1 + .045, o.z0 - .045, o.z0), (o.x0 - .045, o.x1 + .045, o.z1, o.z1 + .045),
                        (o.x0 - .045, o.x0, o.z0, o.z1), (o.x1, o.x1 + .045, o.z0, o.z1)):
        m.box((a, -.121, c), (b, CROWN, dd), s.trim, "paint", m.pick(.001, 0.))
    for a, b, c, dd in ((o.x0, o.x0 + .002, o.z0, o.z1), (o.x1 - .002, o.x1, o.z0, o.z1),
                        (o.x0, o.x1, o.z0, o.z0 + .002), (o.x0, o.x1, o.z1 - .002, o.z1)):
        m.box((a, -.12, c), (b, .11, dd), shade(s.rail, .9), "galvanised")
    m.box((o.x0 - .03, .11, o.z0 - .03), (o.x1 + .03, .1215, o.z0), s.rail, "galvanised")
    m.box((o.x0 - .03, .11, o.z1), (o.x1 + .03, .1215, o.z1 + .03), s.rail, "galvanised")
    m.box((o.x0 - .03, .11, o.z0), (o.x0, .1215, o.z1), s.rail, "galvanised")
    m.box((o.x1, .11, o.z0), (o.x1 + .03, .1215, o.z1), s.rail, "galvanised")
    trimmers(m, o, s, RAILS[1] + .001, RAILS[2] - .001)
    if m.hero:
        x = o.x0 + .03
        while x < o.x1 - .02:
            m.rod((x, .113, o.z0), (x, .113, o.z1), .0018, ZINC, "metal", 6)
            x += .04
        z = o.z0 + .03
        while z < o.z1 - .02:
            m.rod((o.x0, .1165, z), (o.x1, .1165, z), .0018, ZINC, "metal", 6)
            z += .04
        mid = (o.x0 + o.x1) / 2
        for x, z in ((o.x0 - .0225, o.z0 - .0225), (o.x1 + .0225, o.z0 - .0225), (o.x0 - .0225, o.z1 + .0225),
                     (o.x1 + .0225, o.z1 + .0225), (mid, o.z0 - .0225), (mid, o.z1 + .0225)):
            stitch(m, Vector((x, -.121, z)), OUT, s.trim)
        if o.x1 + .34 < w / 2:
            m.label_plate(side, o.x1 + .1, o.z0 + .2, o.x1 + .32, o.z0 + .32, .0025, WHITE, INK, 2, "staple", 9)


def thick(p: tuple[float, float], q: tuple[float, float], width: float) -> list[tuple[float, float]]:
    dx, dy = q[0] - p[0], q[1] - p[1]
    length = math.hypot(dx, dy)
    nx, ny = -dy / length * width / 2, dx / length * width / 2
    return [(p[0] + nx, p[1] + ny), (p[0] - nx, p[1] - ny), (q[0] - nx, q[1] - ny), (q[0] + nx, q[1] + ny)]


def disc(c: tuple[float, float], r: float, n: int) -> list[tuple[float, float]]:
    return [(c[0] + r * math.cos(2 * math.pi * k / n), c[1] + r * math.sin(2 * math.pi * k / n)) for k in range(n)]


def arrow_shape(u: float, v: float, size: float, angle: float) -> list[tuple[float, float]]:
    s = size
    pts = [(-s * .18, -s * .5), (s * .18, -s * .5), (s * .18, s * .05), (s * .42, s * .05), (0., s * .5),
           (-s * .42, s * .05), (-s * .18, s * .05)]
    ca, sa = math.cos(angle), math.sin(angle)
    return [(u + x * ca - y * sa, v + x * sa + y * ca) for x, y in pts]


RUNNER = (((.58, .72), (.45, .42), .13), ((.56, .68), (.72, .6), .07), ((.72, .6), (.86, .67), .065),
          ((.54, .68), (.38, .62), .07), ((.38, .62), (.27, .5), .065), ((.47, .44), (.66, .3), .085),
          ((.66, .3), (.66, .06), .08), ((.44, .42), (.3, .24), .085), ((.3, .24), (.12, .2), .08))


def runner(m: Model, side: Side, u: float, v: float, size: float, depth: float, color: str) -> None:
    def at(p: tuple[float, float]) -> tuple[float, float]:
        return u + p[0] * size, v + p[1] * size

    m.face_prism(side, [at(p) for p in disc((.63, .86), .085, m.seg(16, 8))], depth - .0015, depth, color, "label")
    for p, q, width in RUNNER:
        m.face_prism(side, thick(at(p), at(q), width * size), depth - .0015, depth, color, "label")


def exit_sign(m: Model, side: Side, u0: float, v0: float, width: float, depth: float, angle: float,
              thickness: float = .003) -> None:
    height = width * .45
    m.plate(side, u0, v0, u0 + width, v0 + height, depth, depth + thickness, GREEN, "label", m.pick(.001, 0.))
    if m.far:
        return
    size = height * .82
    runner(m, side, u0 + height * .06, v0 + height * .09, size, depth, WHITE)
    du = u0 + height * .95
    for a, b, c, dd in ((du, du + .02 * width, v0 + height * .12, v0 + height * .88),
                        (du + .22 * width, du + .24 * width, v0 + height * .12, v0 + height * .88),
                        (du, du + .24 * width, v0 + height * .86, v0 + height * .88 + .015 * width)):
        m.plate(side, a, c, b, dd, depth - .0015, depth, WHITE, "label")
    turn = -math.pi / 2 if angle > 0 else math.pi / 2
    m.face_prism(side, arrow_shape(u0 + width * .82, v0 + height * .5, height * .62, turn), depth - .0015, depth,
                 WHITE, "label")
    if m.hero:
        for a, b, c, dd in ((u0 + .01, u0 + width - .01, v0 + .01, v0 + .016),
                            (u0 + .01, u0 + width - .01, v0 + height - .016, v0 + height - .01),
                            (u0 + .01, u0 + .016, v0 + .01, v0 + height - .01),
                            (u0 + width - .016, u0 + width - .01, v0 + .01, v0 + height - .01)):
            m.plate(side, a, c, b, dd, depth - .0008, depth, WHITE, "label")
        for a, c in ((u0 + .02, v0 + .02), (u0 + width - .02, v0 + .02), (u0 + .02, v0 + height - .02),
                     (u0 + width - .02, v0 + height - .02)):
            m.cylinder(side.at(a, c, depth - .0006), side.n, .0045, .0012, CHROME, "metal", 10, top=.003)


def bay_sign(m: Model, side: Side, u0: float, v0: float, width: float, height: float, depth: float, text: str,
             angle: float | None) -> None:
    m.plate(side, u0, v0, u0 + width, v0 + height, depth, depth + .003, WHITE, "label", m.pick(.001, 0.))
    if m.far:
        return
    m.plate(side, u0, v0 + height - .05, u0 + width, v0 + height, depth - .001, depth, TEAL, "label")
    size = height * .55
    m.digits(side, u0 + .05, v0 + height * .14, text, size, depth, INK)
    if angle is not None:
        m.face_prism(side, arrow_shape(u0 + width - height * .45, v0 + height * .42, height * .55, angle),
                     depth - .0015, depth, INK, "label")
    if m.hero:
        for a, c in ((u0 + .025, v0 + .025), (u0 + width - .025, v0 + .025), (u0 + .025, v0 + height - .07),
                     (u0 + width - .025, v0 + height - .07)):
            m.cylinder(side.at(a, c, depth - .0006), side.n, .005, .0012, CHROME, "metal", 10, top=.0032)
        for k in range(3):
            m.plate(side, u0 + .05 + k * .03, v0 + height - .036, u0 + .07 + k * .03, v0 + height - .014,
                    depth - .0016, depth - .001, WHITE, "label")


def wall_sign(m: Model, w: float, d: float, h: float, scheme: str = "slate", code: str = "A-03") -> None:
    s = SCHEMES[scheme]
    envelope(m, -w / 2, w / 2, (), s)
    side = front_side()
    depth = HALF + CROWN - .003
    big = w >= 3.
    width = 1.6 if big else 1.1
    bay_sign(m, side, -width / 2, 2.55, width, .62 if big else .46, depth, code, math.pi / 2 if big else 0.)
    exit_sign(m, side, -.45 if big else -.35, 1.75 if big else 1.82, .9 if big else .7, depth, 1.)
    full_solid(m, w, d, h)


def jamb_frame(m: Model, edge: float, sign: float, top: float, color: str) -> None:
    bev = m.pick(.0012, 0.)
    a, b = span_x(edge, sign, 0., FW)
    m.box((a, -HALF, 0.), (b, -.12, top), color, "paint", bev)
    m.box((a, .12, 0.), (b, HALF, top), color, "paint", bev)
    l0, l1 = span_x(edge, sign, 0., .004)
    m.box((l0, -.12, 0.), (l1, .12, top), color, "paint")
    s0, s1 = span_x(edge, sign, FW - .004, FW)
    m.box((s0, -.12, 0.), (s1, .12, top), color, "paint")
    t0, t1 = span_x(edge, sign, FW, FW + .015)
    m.box((t0, -.12, 0.), (t1, -.093, top - FW), color, "paint", bev)
    if m.hero:
        r0, r1 = span_x(edge, sign, FW + .002, FW + .012)
        m.box((r0, -.093, .01), (r1, -.0905, top - FW - .002), BLACK, "rubber")


def door_frame(m: Model, o: Opening, s: Scheme, strike: tuple[float, ...]) -> None:
    color = s.trim
    bev = m.pick(.0012, 0.)
    for edge, sign in ((o.x0, 1.), (o.x1, -1.)):
        jamb_frame(m, edge, sign, o.z1, color)
    z0 = o.z1 - FW
    m.box((o.x0, -HALF, z0), (o.x1, -.12, o.z1), color, "paint", bev)
    m.box((o.x0, .12, z0), (o.x1, HALF, o.z1), color, "paint", bev)
    m.box((o.x0, -.12, o.z1 - .004), (o.x1, .12, o.z1), color, "paint")
    m.box((o.x0, -.12, z0), (o.x1, .12, z0 + .004), color, "paint")
    m.box((o.x0 + FW, -.12, z0 - .015), (o.x1 - FW, -.093, z0), color, "paint", bev)
    m.box((o.x0 + FW, -.12, 0.), (o.x1 - FW, .12, .006), ALUMINIUM, "metal", m.pick(.002, 0.))
    if m.hero:
        m.box((o.x0 + FW + .012, -.093, z0 - .012), (o.x1 - FW - .012, -.0905, z0 - .002), BLACK, "rubber")
        y = -.11
        while y < .11:
            m.box((o.x0 + FW + .005, y, .006), (o.x1 - FW - .005, y + .004, .008), shade(ALUMINIUM, .8), "metal")
            y += .022
        for x in strike:
            sign = 1. if x < 0 else -1.
            a, b = span_x(x, sign, FW, FW + .0015)
            m.box((a, -.04, .98), (b, .03, 1.2), CHROME, "metal", .0006)
            m.box((a - .001, -.012, 1.06), (b + .001, .012, 1.11), BLACK, "metal")


def hinge_knuckles(m: Model, x: float, z: float, frame_x: float, leafless: bool, sign: float) -> None:
    r = .0065
    for k in range(5):
        a, b = z - .05 + k * .02 + .0008, z - .05 + (k + 1) * .02 - .0008
        m.cylinder((x, LEAF_FACE + r, (a + b) / 2), "Z", r, b - a, "#8a969d", "metal", m.seg(12, 8))
    if not m.hero:
        return
    for zz in (z - .052, z + .052):
        m.cylinder((x, LEAF_FACE + r, zz), "Z", r * .55, .004, shade("#8a969d", .7), "metal", 10)
    a, b = span_x(frame_x, sign, 0., .0015)
    m.box((a, .055, z - .05), (b, LEAF_FACE + r, z + .05), "#8a969d", "metal")
    if not leafless:
        c, d = span_x(x, sign, .002, .03)
        m.box((c, LEAF_FACE - .001, z - .05), (d, LEAF_FACE + .0005, z + .05), "#8a969d", "metal")
        for zz in (z - .03, z, z + .03):
            m.screw(Vector(((c + d) / 2, LEAF_FACE + .0005, zz)), BACK)


def skin(m: Model, lo: tuple[float, float, float], hi: tuple[float, float, float], inward: Vector) -> None:
    if m.hero:
        m.panel(lo, hi, DOOR, "paint", .0015, 1, inward)
    else:
        m.box(lo, hi, DOOR, "paint")


def door_leaf(m: Model, x0: float, x1: float, z0: float, z1: float, hinge_left: bool, code: str) -> None:
    if m.far:
        m.box((x0, -LEAF_FACE, z0), (x1, LEAF_FACE, z1), DOOR, "paint")
        return
    m.box((x0 + .003, -.087, z0 + .003), (x1 - .003, .087, z1 - .003), LEAF_CORE, "paint")
    for a, b, c, dd in ((x0, x0 + .003, z0, z1), (x1 - .003, x1, z0, z1), (x0, x1, z0, z0 + .003),
                        (x0, x1, z1 - .003, z1)):
        m.box((a, -LEAF_FACE, c), (b, LEAF_FACE, dd), shade(DOOR, .8), "paint")
    cx = (x0 + x1) / 2
    vx0, vx1, vz0, vz1 = cx - .11, cx + .11, 1.3, 1.9
    for y0, y1, inward in ((-LEAF_FACE, -.087, BACK), (.087, LEAF_FACE, OUT)):
        for a, b, c, dd in ((x0 + .003, vx0, z0 + .003, z1 - .003), (vx1, x1 - .003, z0 + .003, z1 - .003),
                            (vx0, vx1, z0 + .003, vz0), (vx0, vx1, vz1, z1 - .003)):
            skin(m, (a, y0, c), (b, y1, dd), inward)
    for a, b, c, dd in ((vx0, vx0 + .004, vz0, vz1), (vx1 - .004, vx1, vz0, vz1), (vx0, vx1, vz0, vz0 + .004),
                        (vx0, vx1, vz1 - .004, vz1)):
        m.box((a, -.087, c), (b, .087, dd), shade(DOOR, .7), "paint")
    m.box((vx0, -.004, vz0), (vx1, .004, vz1), GLASS, "glass")
    for y0, y1 in ((-.094, -LEAF_FACE), (LEAF_FACE, .094)):
        for a, b, c, dd in ((vx0 - .02, vx0 + .006, vz0 - .02, vz1 + .02),
                            (vx1 - .006, vx1 + .02, vz0 - .02, vz1 + .02),
                            (vx0, vx1, vz0 - .02, vz0 + .006), (vx0, vx1, vz1 - .006, vz1 + .02)):
            m.box((a, y0, c), (b, y1, dd), FRAME_INK, "paint", m.pick(.0015, 0.))
    for y0, y1, normal in ((-.0915, -LEAF_FACE, OUT), (LEAF_FACE, .0915, BACK)):
        m.box((x0 + .025, y0, z0 + .015), (x1 - .025, y1, z0 + .3), CHROME, "metal", m.pick(.0008, 0.))
        if m.hero:
            for x in (x0 + .045, cx, x1 - .045):
                for z in (z0 + .035, z0 + .28):
                    m.screw(Vector((x, y0 if normal.y < 0 else y1, z)), normal)
    lock = x1 - .07 if hinge_left else x0 + .07
    hinge = x0 if hinge_left else x1
    into = 1. if hinge_left else -1.
    pull_handle(m, lock)
    push_bar(m, x0, x1)
    if m.hero:
        m.label_plate(front_side(), cx - .09, 2.0, cx + .09, 2.09, HALF - LEAF_FACE - .0015, WHITE, INK, 0, "rivet", 3)
        m.digits(front_side(), cx - .05, 2.015, code, .05, HALF - LEAF_FACE - .0015, INK)
        m.label_plate(back_side(), -(cx + .16), 1.12, -(cx - .16), 1.2, HALF - LEAF_FACE - .0015, GREEN, WHITE, 2,
                      "rivet", 5)
    for z in (z0 + .25, (z0 + z1) / 2 + .1, z1 - .25):
        hinge_knuckles(m, hinge, z, hinge - into * .003, False, into)
    closer(m, hinge, into, z1)


def pull_handle(m: Model, x: float) -> None:
    for z in (.88, 1.12):
        m.cylinder((x, -LEAF_FACE - .008, z), OUT, .009, .016, CHROME, "metal", m.seg(14, 8))
    m.cylinder((x, -.114, 1.), "Z", .008, .3, CHROME, "metal", m.seg(16, 8))
    m.cylinder((x, -LEAF_FACE - .0015, .78), OUT, .018, .003, CHROME, "metal", m.seg(20, 10))
    m.cylinder((x, -LEAF_FACE - .006, .78), OUT, .011, .006, BRASS_CYLINDER, "metal", m.seg(16, 8))
    if m.hero:
        m.box((x - .0015, -.0975, .772), (x + .0015, -.0965, .79), BLACK, "metal")
        for z in (.86, 1.14):
            m.sphere((x, -.114, z), .008, CHROME, "metal", 12)


def push_bar(m: Model, x0: float, x1: float) -> None:
    bev = m.pick(.006, .002)
    for a, b in ((x0 + .06, x0 + .15), (x1 - .15, x1 - .06)):
        m.box((a, LEAF_FACE, .97), (b, .121, 1.09), "#3a4650", "paint", bev)
    m.cylinder(((x0 + x1) / 2, .107, 1.03), "X", .013, x1 - x0 - .3, "#c33a2c", "paint", m.seg(20, 8))
    if m.hero:
        for x in (x0 + .15, x1 - .15):
            m.cylinder((x, .107, 1.03), "X", .016, .006, "#3a4650", "plastic", 16)
        m.box(((x0 + x1) / 2 - .08, .118, 1.025), ((x0 + x1) / 2 + .08, .1205, 1.035), WHITE, "label")


def closer(m: Model, hinge: float, into: float, top: float) -> None:
    a, b = span_x(hinge, into, .1, .4)
    z = top + FW + .01
    m.box((a, .09, z), (b, .121, z + .065), "#9aa4aa", "paint", m.pick(.006, .003))
    spindle = hinge + into * .14
    m.cylinder((spindle, .1225, z + .02), BACK, .009, .003, "#5b656c", "metal", 12)
    end = hinge + into * .4
    m.band(Vector((spindle, .1225, z + .02)), Vector((end, .1225, z + .03)), BACK, .018, .0025, "#5b656c")
    m.band(Vector((end, .118, z + .03)), Vector((end - into * .06, .118, top - .05)), BACK, .016, .0025, "#5b656c")
    shoe = end - into * .06
    m.box((shoe - .025, LEAF_FACE, top - .07), (shoe + .025, .108, top - .03), "#5b656c", "metal", m.pick(.002, 0.))
    if m.hero:
        for x in (a, b):
            m.cylinder((x, .1055, z + .0325), "X", .015, .012, "#8a949a", "metal", 16)
        for k in range(3):
            m.cylinder((a + .04 + k * .03, .121, z + .05), BACK, .004, .002, "#c8a25a", "metal", 8)
        for x in (a + .02, b - .02):
            m.screw(Vector((x, .121, z + .055)), BACK)


BRASS_CYLINDER = "#c8a25a"


def door_signs(m: Model, o: Opening, code: str, wide: bool) -> None:
    if m.far:
        return
    width = .7 if wide else .56
    exit_sign(m, back_side(), -width / 2, o.z1 + .21, width, HALF - .123, 1., .0015)
    bay_sign(m, front_side(), -.35, o.z1 + .16, .7, .3, HALF + CROWN - .003, code, None)


def door_bay(m: Model, w: float, d: float, h: float, leaves: int = 1, closed: bool = True, scheme: str = "slate",
             code: str = "D-01") -> None:
    s = SCHEMES[scheme]
    half = .5 if leaves == 1 else 1.
    top = (2.2 if leaves == 1 else 2.4) + FW
    o = Opening(-half, half, 0., top)
    envelope(m, -w / 2, w / 2, (o,), s)
    if m.far:
        m.box((o.x0, -HALF, 0.), (o.x1, HALF, top), s.trim if not closed else DOOR, "paint")
        solids_door(m, w, h, o, closed)
        return
    strike = (o.x1,) if leaves == 1 else ()
    door_frame(m, o, s, strike if not closed else ())
    flashing_trims(m, o, s)
    trimmers(m, o, s, PLINTH + .041, RAILS[1] - .001)
    lo, hi = o.x0 + FW + .003, o.x1 - FW - .003
    z0, z1 = .008, top - FW - .003
    if closed:
        if leaves == 1:
            door_leaf(m, lo, hi, z0, z1, True, code[-2:])
        else:
            door_leaf(m, lo, -.0015, z0, z1, True, code[-2:])
            door_leaf(m, .0015, hi, z0, z1, False, code[-2:])
            m.box((-.012, -.095, z0 + .01), (.035, -LEAF_FACE, z1 - .01), shade(DOOR, .85), "paint", m.pick(.0015, 0.))
    else:
        hinges = ((lo,) if leaves == 1 else (lo, hi))
        for x in hinges:
            into = 1. if x < 0 else -1.
            for z in (z0 + .25, (z0 + z1) / 2 + .1, z1 - .25):
                hinge_knuckles(m, x, z, x - into * .003, True, into)
        if m.hero and leaves == 2:
            m.cylinder((0., -.04, .004), "Z", .012, .004, BLACK, "metal", 12)
    door_signs(m, o, code, leaves == 2)
    solids_door(m, w, h, o, closed)


def solids_door(m: Model, w: float, h: float, o: Opening, closed: bool) -> None:
    if closed:
        full_solid(m, w, .25, h)
        return
    m.solid((-w / 2, -HALF, 0.), (o.x0 + FW + .015, HALF, h))
    m.solid((o.x1 - FW - .015, -HALF, 0.), (w / 2, HALF, h))
    m.solid((o.x0, -HALF, o.z1 - FW - .015), (o.x1, HALF, h))


ROLLER_EDGE = 1.75
HOOD = 3.19


def chevrons(m: Model, side: Side, u0: float, v0: float, u1: float, v1: float, depth: float, pitch: float) -> None:
    k = math.floor((u0 + v0) / pitch) - 1
    while k * pitch < u1 + v1:
        lo, hi = k * pitch, (k + .5) * pitch
        pts = clip([(u0, v0), (u1, v0), (u1, v1), (u0, v1)], 1., 1., lo)
        pts = clip(pts, -1., -1., -hi)
        if len(pts) >= 3:
            m.face_prism(side, pts, depth - .0012, depth, HAZARD_YELLOW, "hazard")
        pts = clip(clip([(u0, v0), (u1, v0), (u1, v1), (u0, v1)], 1., 1., hi), -1., -1., -(k + 1) * pitch)
        if len(pts) >= 3:
            m.face_prism(side, pts, depth - .0012, depth, BLACK, "hazard")
        k += 1


def clip(pts: list[tuple[float, float]], a: float, b: float, c: float) -> list[tuple[float, float]]:
    out: list[tuple[float, float]] = []
    for i, p in enumerate(pts):
        q = pts[(i + 1) % len(pts)]
        fp, fq = a * p[0] + b * p[1] - c, a * q[0] + b * q[1] - c
        if fp >= 0:
            out.append(p)
        if (fp >= 0) != (fq >= 0):
            t = fp / (fp - fq)
            out.append((p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t))
    return distinct(out)


def guide(m: Model, edge: float, sign: float, s: Scheme) -> None:
    a, b = span_x(edge, sign, 0., .08)
    color = "#7d8a92"
    w0, w1 = span_x(edge, sign, 0., .006)
    m.box((w0, -.121, 0.), (w1, -.079, HOOD), color, "galvanised")
    m.box((a, -.121, 0.), (b, -.117, HOOD), color, "galvanised", m.pick(.0008, 0.))
    m.box((a, -.083, 0.), (b, -.079, HOOD), color, "galvanised", m.pick(.0008, 0.))
    lining = span_x(edge, -sign, 0., .004)
    m.box((lining[0], -HALF, 0.), (lining[1], HALF, HOOD), shade(color, .9), "galvanised")
    side = Side(Vector((0., -.121, 0.)), Vector((1., 0., 0.)), UP, OUT, .1)
    chevrons(m, side, a, .02, b, 1.1, 0., .1)
    if not m.hero:
        return
    for y0, y1 in ((-.117, -.113), (-.087, -.083)):
        c, d = span_x(edge, sign, .055, .07)
        m.box((c, y0, .01), (d, y1, HOOD - .01), BLACK, "rubber")
    z = .2
    while z < HOOD - .1:
        c, d = span_x(edge, sign, .015, .06)
        m.box((c, -.079, z - .03), (d, -.074, z + .03), color, "galvanised", .001)
        m.bolt(Vector(((c + d) / 2, -.074, z)), BACK, size=.8)
        z += .4


def kerb(m: Model, edge: float, sign: float) -> None:
    a, b = span_x(edge, sign, .006, .15)
    m.box((a, -.075, 0.), (b, .115, .18), "#8f918d", "concrete", m.pick(.006, .002))
    face = b if sign > 0 else a
    side = Side(Vector((face, 0., 0.)), Vector((0., 1., 0.)), UP, Vector((sign, 0., 0.)), .1)
    chevrons(m, side, -.07, .01, .11, .17, 0., .08)
    top = Side(Vector((0., 0., .18)), Vector((1., 0., 0.)), Vector((0., 1., 0.)), UP, .1)
    chevrons(m, top, a + .005, -.07, b - .005, .11, 0., .08)
    m.box((a + .02, .115, .03), (b - .02, .1245, .15), RUBBER, "rubber", m.pick(.004, .002))
    if m.hero:
        for z in (.06, .12):
            m.cylinder(((a + b) / 2, .1215, z), BACK, .008, .002, ZINC, "metal", 12)


def lath(m: Model, z0: float, x0: float, x1: float) -> None:
    if not m.hero:
        m.box((x0, -.11, z0), (x1, -.09, z0 + .075), "#8e9aa2", "galvanised")
        return
    pts = [(-.104, z0), (-.1085, z0 + .01), (-.111, z0 + .025), (-.111, z0 + .05), (-.1085, z0 + .065),
           (-.104, z0 + .075), (-.094, z0 + .075), (-.091, z0 + .062), (-.0895, z0 + .045), (-.0895, z0 + .03),
           (-.091, z0 + .013), (-.094, z0)]
    m.prism(pts, x0, x1, "#8e9aa2", "galvanised", axis="X")
    m.box((x0 + .3, -.1115, z0 + .036), (x1 - .3, -.1105, z0 + .039), shade("#8e9aa2", .8), "galvanised")
    for x in (x0 - .015, x1 - .005):
        m.box((x, -.11, z0 + .008), (x + .02, -.09, z0 + .067), "#1d2227", "plastic", .002)


def curtain(m: Model, bottom: float, s: Scheme) -> None:
    x0, x1 = -ROLLER_EDGE + .015, ROLLER_EDGE - .015
    m.box((x0, -.11, bottom - .02), (x1, -.09, bottom), BLACK, "rubber", m.pick(.004, 0.))
    m.box((x0, -.113, bottom), (x1, -.087, bottom + .05), ALUMINIUM, "metal", m.pick(.002, 0.))
    z = bottom + .05
    while z + .075 <= HOOD + .001:
        lath(m, z, x0 + .015, x1 - .015)
        z += .075
    if m.hero:
        for x in (-1., 1.):
            for dx in (-.05, .05):
                m.cylinder((x + dx, -.081, bottom + .025), BACK, .006, .012, CHROME, "metal", 10)
            m.cylinder((x, -.072, bottom + .025), "X", .007, .12, CHROME, "metal", 12)
        m.cylinder((0., -.1145, bottom + .025), OUT, .012, .003, CHROME, "metal", 16)
        m.cylinder((0., -.1175, bottom + .025), OUT, .007, .004, BRASS_CYLINDER, "metal", 12)


def strip_curtain(m: Model) -> None:
    m.box((-1.62, .092, 3.1), (1.62, .114, HOOD), ZINC, "galvanised", m.pick(.002, 0.))
    for k in range(15):
        c = -1.45 + .2 * k
        y0, y1 = (.098, .101) if k % 2 == 0 else (.102, .105)
        lo, hi = (c - .15, y0, .015), (c + .15, y1, 3.1)
        if m.hero:
            m.slab(lo, hi, PVC, "plastic", .0012, bow=.006, step=.06, inward=OUT)
            m.box((c - .14, .09, 3.06), (c + .14, .115, 3.1), "#6f7b82", "metal", .001)
            for x in (c - .1, c + .1):
                m.bolt(Vector((x, .115, 3.08)), BACK, size=.8)
        else:
            m.box(lo, hi, PVC, "plastic")


def hood(m: Model, state: str, s: Scheme) -> None:
    e = ROLLER_EDGE
    face = .1175
    if not m.hero:
        m.box((-e, -face - .003, HOOD), (e, -face, CAP_LO), s.cladding, "paint")
    else:
        m.panel((-e, -face - .003, HOOD), (e, -face, CAP_LO), s.cladding, "paint", .0015, 3, BACK)
        for z in (3.3, 3.79):
            m.box((-e + .01, -.1235, z), (e - .01, -face - .003, z + .018), shade(s.cladding, 1.1), "paint", .002)
        x = -e + .1
        while x < e - .05:
            for z in (3.345, 3.765):
                stitch(m, Vector((x, -face - .003, z)), OUT, s.cladding)
            x += .4
    side = Side(Vector((0., -face - .003, 0.)), Vector((1., 0., 0.)), UP, OUT, e)
    chevrons(m, side, -e + .02, HOOD + .015, e - .02, HOOD + .07, 0., .12)
    m.box((-1.66, -.085, HOOD), (1.66, .1246, HOOD + .02), "#5b656c", "metal")
    for edge, sign in ((-e, 1.), (e, -1.)):
        a, b = span_x(edge, sign, .006, .04)
        m.box((a, -.11, HOOD + .02), (b, .118, CAP_LO - .01), "#6a767e", "metal", m.pick(.002, 0.))
        if m.hero:
            for y, z in ((-.08, 3.3), (.08, 3.3), (-.08, 3.72), (.08, 3.72)):
                m.bolt(Vector((b if sign > 0 else a, y, z)), Vector((sign, 0., 0.)))
    radius = {"closed": .07, "half": .085, "open": .105}[state]
    axle_y, axle_z = -.005, 3.52
    m.cylinder((-.09, axle_y, axle_z), "X", .03, 3.3, "#5b656c", "metal", m.seg(16, 8))
    m.cylinder((-.12, axle_y, axle_z), "X", radius, 3.1, "#8e9aa2", "galvanised", m.seg(40, 12))
    if m.hero:
        for k in range(1, 4):
            m.cylinder((-.12, axle_y, axle_z), "X", radius * k / 4 + .004, 3.104, shade("#8e9aa2", .8 + .05 * k),
                       "galvanised", 32)
    motor(m, s)
    chain_wheel(m)


def motor(m: Model, s: Scheme) -> None:
    x, y, z = 1.6, -.005, 3.52
    m.cylinder((x, y, z), "X", .062, .16, "#3e5566", "paint", m.seg(32, 10))
    m.box((x - .08, y - .055, z - .07), (x - .03, y + .055, z + .07), "#2f3f4b", "paint", m.pick(.006, .003))
    m.box((x - .03, y - .03, z + .06), (x + .04, y + .03, z + .1), "#2f3f4b", "paint", m.pick(.004, .002))
    if m.hero:
        for k in range(9):
            m.cylinder((x - .06 + k * .015, y, z), "X", .068, .004, "#3e5566", "paint", 32)
        m.cylinder((x + .085, y, z), "X", .05, .012, "#2f3f4b", "paint", 24)
        m.cylinder((x + .01, y, z + .11), "Z", .009, .02, BLACK, "rubber", 10)
        m.rod((x - .05, y + .05, z - .06), (x - .05, y + .09, z - .1), .004, "#c33a2c", "paint", 8)
        m.sphere((x - .05, y + .09, z - .1), .009, "#c33a2c", "plastic", 10)
        m.label_plate(Side(Vector((0., y - .062, 0.)), Vector((1., 0., 0.)), UP, OUT, .05), x - .04, z - .02, x + .04,
                      z + .02, -.0015, WHITE, INK, 2, "rivet", 11)


def chain_wheel(m: Model) -> None:
    x, y, z = -1.705, .06, 3.35
    m.cylinder((x, y, z), "X", .05, .012, "#5b656c", "metal", m.seg(24, 10))
    m.box((x - .02, -.02, z - .02), (x + .02, y, z + .2), "#4a555c", "metal", m.pick(.003, 0.))
    if not m.hero:
        for yy in (y - .05, y + .05):
            m.rod((x, yy, z), (x, yy, 1.05), .003, "#5b656c", "metal", 6)
        return
    for k in range(16):
        a = k * math.pi / 8
        m.box((x - .004, y + .052 * math.cos(a) - .004, z + .052 * math.sin(a) - .004),
              (x + .004, y + .052 * math.cos(a) + .004, z + .052 * math.sin(a) + .004), "#5b656c", "metal")
    for yy in (y - .05, y + .05):
        k = 0
        zz = z
        while zz > 1.05:
            link(m, x, yy, zz, k % 2 == 0)
            zz -= .026
            k += 1
    for k in range(5):
        a = math.pi + k * math.pi / 4
        link(m, x, y + .05 * math.cos(a), 1.04 + .05 * math.sin(a), k % 2 == 0)


def link(m: Model, x: float, y: float, z: float, along_x: bool) -> None:
    t, ri, a = .0028, .004, .009
    reach = ri + t / 2
    length = a + ri + t
    color = "#4f5a61"
    for off in (-reach, reach):
        cx, cy = (x + off, y) if along_x else (x, y + off)
        m.box((cx - t / 2, cy - t / 2, z - length), (cx + t / 2, cy + t / 2, z + length), color, "metal")
    for zz in (z - length + t / 2, z + length - t / 2):
        lo = (x - reach, y - t / 2, zz - t / 2) if along_x else (x - t / 2, y - reach, zz - t / 2)
        hi = (x + reach, y + t / 2, zz + t / 2) if along_x else (x + t / 2, y + reach, zz + t / 2)
        m.box(lo, hi, color, "metal")


def control_box(m: Model) -> None:
    x0, x1, z0, z1 = 1.8, 1.95, 1.46, 1.74
    m.box((1.85, .04, RAILS[0]), (1.9, .062, RAILS[1]), ZINC, "galvanised")
    m.box((x0, .062, z0), (x1, .118, z1), "#b8c0c4", "plastic", m.pick(.005, .002))
    for k, color in enumerate(("#2e9e5b", "#c0392b", "#2f3a42")):
        m.cylinder((1.875, .1195, z1 - .06 - k * .055), BACK, .014, .003, color, "plastic", m.seg(16, 8))
    m.cylinder((1.875, .1205, z1 - .23), BACK, .01, .005, CHROME, "metal", m.seg(14, 8))
    m.tube([(1.875, .09, z1), (1.875, .09, 3.3), (1.68, .09, 3.3), (1.68, .03, 3.58)], .01, "#2f3a42", "plastic",
           m.seg(10, 6))
    if m.hero:
        for xx, zz in ((x0 + .012, z0 + .012), (x1 - .012, z0 + .012), (x0 + .012, z1 - .012), (x1 - .012, z1 - .012)):
            m.screw(Vector((xx, .118, zz)), BACK)
        for k in range(3):
            m.box((1.84, .118, z1 - .085 - k * .055), (1.91, .1195, z1 - .075 - k * .055), WHITE, "label")
        z = 1.85
        while z < 3.25:
            m.box((1.86, .09, z - .01), (1.89, .1015, z + .01), ZINC, "metal")
            z += .35
        m.cylinder((1.875, .1225, z1 - .23), BACK, .002, .002, BLACK, "metal", 6)


def roller_bay(m: Model, w: float, d: float, h: float, state: str = "closed", scheme: str = "steel",
               code: str = "03") -> None:
    s = SCHEMES[scheme]
    e = ROLLER_EDGE
    o = Opening(-e, e, 0., CAP_LO)
    envelope(m, -w / 2, w / 2, (o,), s)
    bottom = {"closed": .02, "half": 1.9, "open": 3.12}[state]
    if m.far:
        m.box((-e, -HALF, HOOD), (e, HALF, CAP_LO), s.cladding, "paint")
        if state != "open":
            m.box((-e, -.11, bottom), (e, -.09, HOOD), "#8e9aa2", "galvanised")
        roller_solids(m, w, h, state)
        return
    for edge, sign in ((-e, 1.), (e, -1.)):
        guide(m, edge, sign, s)
        kerb(m, edge, sign)
    flashing_trims(m, Opening(-e, e, SHEET_LO, CAP_LO - .09), s, head=False)
    hood(m, state, s)
    curtain(m, bottom, s)
    if state == "closed":
        strip_curtain(m)
    control_box(m)
    bay_sign(m, front_side(), -.35, 3.4, .7, .34, .0025, code, math.pi)
    roller_solids(m, w, h, state)


def roller_solids(m: Model, w: float, h: float, state: str) -> None:
    if state == "closed":
        full_solid(m, w, .25, h)
        return
    e = ROLLER_EDGE - .15
    m.solid((-w / 2, -HALF, 0.), (-e, HALF, h))
    m.solid((e, -HALF, 0.), (w / 2, HALF, h))
    m.solid((-e, -HALF, 3.08), (e, HALF, h))
    if state == "half":
        m.solid((-e, -.115, 1.86), (e, -.085, 3.08))



def wall_spec(name: str, w: float, build: Callable[..., None], variant: str, category: str = "obstacle",
              repeat: bool = False, options: tuple[tuple[str, str | int | float | bool], ...] = (),
              tag: str = "wall", family: str = "cladding_wall") -> Spec:
    return Spec(name, category, "warehouse", (w, .25, HEIGHT), build, tag, family, variant, STRETCH, options=options,
                repeat={"axis": "w", "pitch": w, "start": None, "end": None} if repeat else None,
                module={"pitch": [w, .25], "joins": ["-x", "+x"], "profile": "wall"})


def post_spec(name: str, build: Callable[..., None], variant: str, joins: list[str],
              options: tuple[tuple[str, str | int | float | bool], ...] = ()) -> Spec:
    return Spec(name, "module", "warehouse", (.25, .25, HEIGHT), build, "wall", "cladding_corner", variant,
                ((1., 1., 1.), (1., 1., 1.)), options=options,
                module={"pitch": [.25, .25], "joins": joins, "profile": "wall"})


DOORS = "door_frame"
BAYS = "cladding_bay"
SPECS = (
    wall_spec("wall_plain_4m", 4., wall_plain, "plain_4m", repeat=True),
    wall_spec("wall_plain_2m", 2., wall_plain, "plain_2m", repeat=True, options=(("scheme", "steel"),)),
    wall_spec("wall_plain_1m", 1., wall_plain, "plain_1m", "module", repeat=True),
    wall_spec("wall_window_4m", 4., wall_window, "window_4m", options=(("half", 1.5), ("panes", 4)), family=BAYS),
    wall_spec("wall_window_2m", 2., wall_window, "window_2m", options=(("half", .75), ("panes", 2)), family=BAYS),
    wall_spec("wall_vent_2m", 2., wall_vent, "vent_2m", options=(("scheme", "steel"),), family=BAYS),
    wall_spec("wall_sign_4m", 4., wall_sign, "sign_4m", options=(("code", "A-03"),), family=BAYS),
    post_spec("wall_corner_outer", wall_corner, "corner_outer", ["-x", "+z"], (("outer", True),)),
    post_spec("wall_corner_inner", wall_corner, "corner_inner", ["-x", "+z"]),
    post_spec("wall_end_cap", wall_end_cap, "end_cap", ["-x"]),
    wall_spec("door_single_closed", 4., door_bay, "single_closed", options=(("code", "D-01"),), tag=DOORS,
              family="personnel_door"),
    wall_spec("door_single_open", 4., door_bay, "single_open", "structure",
              options=(("closed", False), ("code", "D-02")), tag=DOORS, family="personnel_door"),
    wall_spec("door_double_closed", 4., door_bay, "double_closed", options=(("leaves", 2), ("code", "D-03")),
              tag=DOORS, family="personnel_door"),
    wall_spec("door_double_open", 4., door_bay, "double_open", "structure",
              options=(("leaves", 2), ("closed", False), ("code", "D-04")), tag=DOORS, family="personnel_door"),
    wall_spec("door_roller_closed", 4., roller_bay, "roller_closed", options=(("code", "01"),), tag=DOORS,
              family="roller_door"),
    wall_spec("door_roller_half", 4., roller_bay, "roller_half", "structure",
              options=(("state", "half"), ("code", "02")), tag=DOORS, family="roller_door"),
    wall_spec("door_roller_open", 4., roller_bay, "roller_open", "structure",
              options=(("state", "open"), ("code", "03")), tag=DOORS, family="roller_door"),
)
