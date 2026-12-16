"""Palletised loads: interlocked cartons, stretch-wrapped mixed loads, slumped sacks and strapped drums."""
from __future__ import annotations

import math
import random

import bmesh
from mathutils import Matrix, Vector

from minimac_kit import BLACK, GOLD, INK, TEAL, WHITE, ZINC, Model, Side, Spec, pallet, shade

Region = tuple[float, float, float, float]
Rect = tuple[float, float, float, float]

X, Y, Z = Vector((1., 0., 0.)), Vector((0., 1., 0.)), Vector((0., 0., 1.))
PALLET_H = .144
TIMBER, BLOCK = "#b98b55", "#9c7140"
CARTONS = ("#b98f5c", "#a8804f", "#c49b66", "#b48a57")
TAPES = ("#c9a467", "#8d6a3e", "#d9cfa8", TEAL)
CORNER = "#7a6448"
CORE = "#2a2119"
FILM, FILM_CLEAR = "#dbe5e9", "#cfe0e8"
STRAP = "#d8d1bf"
SACKS = (("#d9d4c4", TEAL), ("#b8956a", "#2f4b63"), ("#e2ddd0", GOLD))
DRUMS = ("#2c5d8f", "#2c5d8f", "#1d2328", "#d9772b")
GHS_RED = "#c0392b"
SEGMENTS = {"0": "abcdef", "1": "bc", "2": "abged", "3": "abgcd", "4": "fgbc", "5": "afgcd", "6": "afgedc",
            "7": "abc", "8": "abcdefg", "9": "abcdfg", "A": "abcefg", "B": "cdefg", "C": "adef", "D": "bcdeg",
            "E": "adefg", "F": "aefg", "H": "bcefg", "L": "def", "P": "abefg", "U": "bcdef", "-": "g"}


def box_faces(lo: Vector, hi: Vector) -> dict[str, Side]:
    cx, cy = (lo.x + hi.x) / 2, (lo.y + hi.y) / 2
    hx, hy = (hi.x - lo.x) / 2, (hi.y - lo.y) / 2
    return dict(front=Side(Vector((cx, lo.y, lo.z)), X, Z, -Y, hx),
                back=Side(Vector((cx, hi.y, lo.z)), -X, Z, Y, hx),
                left=Side(Vector((lo.x, cy, lo.z)), -Y, Z, -X, hy),
                right=Side(Vector((hi.x, cy, lo.z)), Y, Z, X, hy),
                top=Side(Vector((cx, cy, hi.z)), X, Y, Z, hx))


def shrink(region: Region, by: float) -> Region:
    return region[0] + by, region[1] + by, region[2] - by, region[3] - by


def segment_bars(text: str, u: float, v: float, size: float) -> list[Rect]:
    w, t = size * .55, size * .12
    bars: list[Rect] = []
    for i, ch in enumerate(text):
        x = u + i * (w + size * .3)
        table = {"a": (x, v + size - t, x + w, v + size), "g": (x, v + size / 2 - t / 2, x + w, v + size / 2 + t / 2),
                 "d": (x, v, x + w, v + t), "f": (x, v + size / 2, x + t, v + size),
                 "b": (x + w - t, v + size / 2, x + w, v + size), "e": (x, v, x + t, v + size / 2),
                 "c": (x + w - t, v, x + w, v + size / 2)}
        bars.extend(table[key] for key in SEGMENTS.get(ch, ""))
    return bars


def text_width(text: str, size: float) -> float:
    return len(text) * size * .85 - size * .3


def light_pallet(m: Model, cx: float, cy: float, z0: float, w: float = 1.2, d: float = 1.0,
                 color: str = TIMBER, block: str = BLOCK) -> None:
    hw, hd = w / 2, d / 2
    if m.far:
        m.box((cx - hw, cy - hd, z0), (cx + hw, cy + hd, z0 + PALLET_H), shade(color, .85), "wood")
        return
    zb1, zt0, ztop = z0 + .022, z0 + .122, z0 + PALLET_H
    bevel = m.pick(.003, 0.)
    m.box((cx - hw + .04, cy - hd + .04, zb1), (cx + hw - .04, cy + hd - .04, zt0), CORE, "wood")
    for y0, y1 in ((-hd, -hd + .1), (-.05, .05), (hd - .1, hd)):
        m.box((cx - hw + .004, cy + y0, z0), (cx + hw - .004, cy + y1, zb1), shade(color, .94), "wood", bevel)
    for x0, x1 in ((-hw, -hw + .145), (-.0725, .0725), (hw - .145, hw)):
        for y0, y1 in ((-hd, -hd + .1), (-.05, .05), (hd - .1, hd)):
            m.box((cx + x0, cy + y0, zb1), (cx + x1, cy + y1, zt0), block, "wood")
    boards = 7
    gap = (w - boards * .1) / (boards - 1)
    for k in range(boards):
        x0 = cx - hw + k * (.1 + gap)
        m.box((x0, cy - hd, zt0), (x0 + .1, cy + hd, ztop), shade(color, 1. + .05 * ((k * 7) % 3 - 1)), "wood", bevel)
        if not m.hero:
            continue
        for y in (-hd + .05, 0., hd - .05):
            m.nail(Vector((x0 + (.03 if (k + round(y * 10)) % 2 else .07), cy + y, ztop)), Z)
    if m.hero:
        for sy in (-1, 1):
            s = box_faces(Vector((cx - .0725, cy - hd, zb1)), Vector((cx + .0725, cy + hd, zt0)))["front" if sy < 0 else "back"]
            m.plate(s, -.05, .02, .05, .08, -.0006, 0., shade(block, .62), "label")
            m.plate(s, -.044, .026, .044, .074, -.0009, -.0006, shade(block, 1.08), "label")
            for k in range(3):
                m.plate(s, -.036, .034 + k * .013, .02 + .01 * k, .04 + k * .013, -.0012, -.0009, shade(block, .55), "label")


def sticker(m: Model, s: Side, u0: float, v0: float, u1: float, v1: float, rng: random.Random,
            paper: str = WHITE) -> None:
    m.plate(s, u0, v0, u1, v1, -.0007, 0., paper, "label")
    span = u1 - u0
    u = u0 + span * .08
    while u < u1 - span * .1:
        bar = rng.choice((.0011, .0018, .0027))
        m.plate(s, u, v0 + (v1 - v0) * .08, u + bar, v0 + (v1 - v0) * .42, -.001, -.0007, INK, "label")
        u += bar + rng.choice((.0011, .0019))
    for k in range(3):
        top = v1 - (v1 - v0) * (.12 + k * .15)
        m.plate(s, u0 + span * .08, top - (v1 - v0) * .06, u0 + span * rng.uniform(.5, .9), top, -.001, -.0007, INK,
                "label")


def handhole(m: Model, s: Side, u: float, v: float) -> None:
    pts = [(u + .03 + .016 * math.cos(a), v + .016 * math.sin(a)) for a in (math.pi * (k / 6 - .5) for k in range(7))]
    pts += [(u - .03 - .016 * math.cos(a), v - .016 * math.sin(a)) for a in (math.pi * (k / 6 - .5) for k in range(7))]
    m.face_prism(s, pts, -.0006, 0., "#2a2016", "cardboard")


def carton_marks(m: Model, s: Side, height: float, end: bool, tape: str, rng: random.Random, label: bool) -> None:
    half = s.half
    tw = .024
    if end:
        m.plate(s, -tw, height - .07, tw, height, -.0007, 0., tape, "plastic")
        m.plate(s, -tw, 0., tw, .07, -.0007, 0., tape, "plastic")
        if rng.random() < .45 and height > .18:
            handhole(m, s, 0., height * .66)
    roll = rng.random()
    if roll < .4 and half > .12:
        for du in (-half * .55, half * .55):
            m.arrow(s, du, height * .55, min(.07, height * .3), 0., INK)
    elif roll < .65 and half > .1:
        code = f"{rng.randrange(10)}{rng.choice('ABCDEFHLPU')}{rng.randrange(10)}"
        size = min(.045, height * .2)
        u = -text_width(code, size) / 2
        for u0, v0, u1, v1 in segment_bars(code, u, height * .3, size):
            m.plate(s, u0, v0, u1, v1, -.0012, 0., INK, "label")
    if label and half > .1:
        u0 = rng.uniform(-half + .02, half - .14)
        sticker(m, s, u0, height * .18, u0 + .1, height * .18 + .13 if height > .3 else height * .8, rng)


def bulged_box(m: Model, lo: Vector, hi: Vector, color: str, part: str, rng: random.Random, bulge: float) -> None:
    size = hi - lo
    half = size / 2
    piece = bmesh.new()
    bmesh.ops.create_cube(piece, size=1.)
    bmesh.ops.scale(piece, vec=size, verts=list(piece.verts))
    bmesh.ops.subdivide_edges(piece, edges=list(piece.edges), cuts=4, use_grid_fill=True)
    piece.normal_update()
    sharp = [e for e in piece.edges if len(e.link_faces) == 2 and e.link_faces[0].normal.dot(e.link_faces[1].normal) < .5]
    edges = list(bmesh.ops.bevel(piece, geom=sharp, offset=.004, offset_type="OFFSET", segments=2, profile=.5,
                                 affect="EDGES", clamp_overlap=True)["faces"])
    dents = [(rng.choice((0, 1)), rng.choice((-1., 1.)), rng.uniform(-.6, .6), rng.uniform(-.5, .5)) for _ in range(rng.randrange(0, 3))]
    for v in piece.verts:
        offset = Vector((0., 0., 0.))
        for axis in range(3):
            if abs(v.co[axis]) < half[axis] - .0045:
                continue
            b, c = [k for k in range(3) if k != axis]
            s, t = v.co[b] / half[b], v.co[c] / half[c]
            weight = max(0., 1 - s * s) * max(0., 1 - t * t)
            sign = 1. if v.co[axis] > 0 else -1.
            if axis == 2:
                offset[axis] -= bulge * .6 * weight if sign > 0 else 0.
                continue
            offset[axis] += sign * bulge * weight
            for dent_axis, dent_sign, du, dv in dents:
                if dent_axis != axis or dent_sign != sign:
                    continue
                reach = math.hypot(s - du, (v.co.z / half.z) - dv)
                if reach < .35:
                    offset[axis] -= sign * .005 * (1 - (reach / .35) ** 2) ** 2
        v.co += offset
    bmesh.ops.translate(piece, vec=(lo + hi) / 2, verts=list(piece.verts))
    m.merge(piece, color, part, edges)


def carton(m: Model, lo: Vector, hi: Vector, tone: str, tape: str, outer: list[str], top: bool,
           rng: random.Random, label: bool, rich: bool = False) -> None:
    if rich and m.hero:
        bulged_box(m, lo, hi, tone, "cardboard", rng, .0035)
    else:
        m.box((lo.x, lo.y, lo.z), (hi.x, hi.y, hi.z), tone, "cardboard", .005)
    faces = box_faces(lo, hi)
    along_x = hi.x - lo.x >= hi.y - lo.y
    if top:
        s = faces["top"]
        if along_x:
            m.plate(s, -s.half, -.024, s.half, .024, -.0007, 0., tape, "plastic")
        else:
            m.plate(s, -.024, -(hi.y - lo.y) / 2, .024, (hi.y - lo.y) / 2, -.0007, 0., tape, "plastic")
    for name in outer:
        end = (name in ("left", "right")) == along_x
        carton_marks(m, faces[name], hi.z - lo.z, end, tape, rng, label and name in ("front", "back", "right"))
        if rich and m.hero and not end and rng.random() < .5:
            s = faces[name]
            m.plate(s, -s.half + .03, .03, -s.half + .11, .07, -.0006, 0., TEAL, "label")
            m.plate(s, -s.half + .04, .045, -s.half + .1, .055, -.0009, -.0006, WHITE, "label")


def carton_cells(region: Region, flip: bool) -> list[Region]:
    x0, y0, x1, y1 = region
    a, b = (x1 - x0) / 3, (x1 - x0) / 4
    block = min(2 * b, (y1 - y0) * .64)
    yb = y1 - block if flip else y0
    yr0, yr1 = (y0, y1 - block) if flip else (y0 + block, y1)
    cells = [(x0 + c * a, yb + r * block / 2, x0 + (c + 1) * a, yb + (r + 1) * block / 2) for r in range(2) for c in range(3)]
    cells += [(x0 + c * b, yr0, x0 + (c + 1) * b, yr1) for c in range(4)]
    return cells


def outer_faces(cell: Region, region: Region) -> list[str]:
    names = []
    if abs(cell[1] - region[1]) < 1e-6:
        names.append("front")
    if abs(cell[3] - region[3]) < 1e-6:
        names.append("back")
    if abs(cell[0] - region[0]) < 1e-6:
        names.append("left")
    if abs(cell[2] - region[2]) < 1e-6:
        names.append("right")
    return names


def corner_boards(m: Model, region: Region, z0: float, z1: float) -> None:
    x0, y0, x1, y1 = region
    t, leg = .005, .055
    bevel = m.pick(.0015, 0.)
    for cx, sx in ((x0, 1), (x1, -1)):
        for cy, sy in ((y0, 1), (y1, -1)):
            ax = sorted((cx, cx + sx * leg))
            ay = sorted((cy, cy + sy * t))
            m.box((ax[0], ay[0], z0), (ax[1], ay[1], z1), CORNER, "cardboard", bevel)
            bx = sorted((cx, cx + sx * t))
            by = sorted((cy + sy * t, cy + sy * leg))
            m.box((bx[0], by[0], z0), (bx[1], by[1], z1), shade(CORNER, .92), "cardboard", bevel)


def straps(m: Model, region: Region, z0: float, z1: float, xs: list[float], color: str) -> None:
    x0, y0, x1, y1 = region
    for x in xs:
        m.band(Vector((x, y0, z0)), Vector((x, y0, z1 - .0012)), -Y, .016, .0011, color, "plastic")
        m.band(Vector((x, y1, z0)), Vector((x, y1, z1 - .0012)), Y, .016, .0011, color, "plastic")
        m.band(Vector((x, y0, z1 - .0012)), Vector((x, y1, z1 - .0012)), Z, .016, .0011, color, "plastic")
        if m.hero:
            m.box((x - .014, y0 - .0024, z1 - .2), (x + .014, y0 - .0011, z1 - .17), ZINC, "metal", .0006)


def carton_load(m: Model, region: Region, z0: float, top: float, seed: int, rich: bool = True, strap_count: int = 2,
                tone: int = -1) -> None:
    rng = random.Random(seed)
    color = CARTONS[tone if tone >= 0 else seed % len(CARTONS)]
    tape = TAPES[(seed // 3) % len(TAPES)]
    cap = .004
    stack = shrink(region, .006)
    z_top = top - cap - (.0012 if strap_count else 0.)
    layers = max(1, round((z_top - z0) / .27))
    lh = (z_top - z0) / layers
    if m.far:
        m.box((stack[0], stack[1], z0), (stack[2], stack[3], top), color, "cardboard")
        return
    if not m.hero:
        for k in range(layers):
            m.box((stack[0], stack[1], z0 + k * lh), (stack[2], stack[3], z0 + (k + 1) * lh), shade(color, 1. - .04 * (k % 2)),
                  "cardboard", .004)
    else:
        m.box((stack[0] + .03, stack[1] + .03, z0), (stack[2] - .03, stack[3] - .03, z_top - .01), CORE, "cardboard")
        labels_left = 2 if rich else 1
        for k in range(layers):
            cells = carton_cells(stack, k % 2 == 1)
            for cell in cells:
                outer = outer_faces(cell, stack)
                top_layer = k == layers - 1
                if not outer and not top_layer:
                    continue
                gap = [rng.uniform(.002, .005) for _ in range(4)]
                lo = Vector((cell[0] + gap[0], cell[1] + gap[1], z0 + k * lh))
                hi = Vector((cell[2] - gap[2], cell[3] - gap[3], z0 + (k + 1) * lh - .002))
                label = labels_left > 0 and bool(outer) and rng.random() < (.35 if rich else .2)
                labels_left -= 1 if label else 0
                carton(m, lo, hi, color, tape, outer, top_layer, rng, label, rich)
    corner_boards(m, region, z0 + .01, z_top)
    m.box((stack[0] + .01, stack[1] + .01, z_top), (stack[2] - .01, stack[3] - .01, z_top + cap), shade(color, .86),
          "cardboard", m.pick(.002, 0.))
    if strap_count:
        cx = (region[0] + region[2]) / 2
        span = (region[2] - region[0]) * .28
        xs = [cx] if strap_count == 1 else [cx - span, cx + span]
        straps(m, stack, z0 - .02, top, xs, BLACK if rich else STRAP)


def tote(m: Model, lo: Vector, hi: Vector, color: str) -> None:
    m.box((lo.x, lo.y, lo.z), (hi.x, hi.y, hi.z - .03), color, "plastic", .006)
    m.box((lo.x, lo.y, hi.z - .03), (hi.x, hi.y, hi.z), shade(color, 1.08), "plastic", .005)
    if not m.hero:
        return
    faces = box_faces(lo, hi)
    for name in ("front", "back", "left", "right"):
        s = faces[name]
        ribs = max(2, int(s.half * 2 / .09))
        for k in range(ribs):
            u = -s.half + .04 + (2 * s.half - .08) * k / max(1, ribs - 1)
            m.plate(s, u - .006, .01, u + .006, hi.z - lo.z - .035, -.004, 0., shade(color, .9), "plastic")
        if name in ("left", "right"):
            handhole(m, s, 0., hi.z - lo.z - .065)
        else:
            m.plate(s, -.06, .05, .06, .1, -.0008, 0., WHITE, "label")


def mixed_inner(m: Model, region: Region, z0: float, top: float, rng: random.Random) -> None:
    x0, y0, x1, y1 = region
    plan = [("big", .34), ("tote", .3), ("carton", .3), ("small", .28)]
    tiers: list[tuple[str, float, float]] = []
    z = z0
    for kind, height in plan:
        if top - z < .1:
            break
        tall = height if top - z - height >= .12 else top - z
        tiers.append((kind, z, z + tall))
        z += tall
    if tiers and tiers[-1][2] < top - 1e-6:
        kind, a, _ = tiers[-1]
        tiers[-1] = (kind, a, top)
    colors = {"big": "#b08552", "tote": "#58707f", "carton": "#c49b66", "small": "#a8804f"}
    if not m.hero:
        for kind, a, b in tiers:
            m.box((x0, y0, a), (x1, y1, b - .002), colors[kind], "plastic" if kind == "tote" else "cardboard", .004)
        return
    m.box((x0 + .04, y0 + .04, z0), (x1 - .04, y1 - .04, top - .02), CORE, "cardboard")
    for index, (kind, a, b) in enumerate(tiers):
        grid = {"big": (2, 2), "tote": (3, 2), "carton": (3, 3), "small": (4, 3)}[kind]
        cw, cd = (x1 - x0) / grid[0], (y1 - y0) / grid[1]
        for i in range(grid[0]):
            for j in range(grid[1]):
                lo = Vector((x0 + i * cw + .003, y0 + j * cd + .003, a))
                drop = rng.uniform(0., .05) if index == len(tiers) - 1 else rng.uniform(0., .012)
                hi = Vector((x0 + (i + 1) * cw - .003, y0 + (j + 1) * cd - .003, b - .003 - drop))
                outer = outer_faces((lo.x - .003, lo.y - .003, hi.x + .003, hi.y + .003), region)
                if not outer and index != len(tiers) - 1:
                    continue
                if kind == "tote":
                    tote(m, lo, hi, colors[kind] if (i + j) % 3 else "#3f7f9a")
                    continue
                carton(m, lo, hi, colors[kind], TAPES[(i + 2 * j) % 3], outer, index == len(tiers) - 1, rng, False)


def ring_cuts(region: Region, radius: float, step: float) -> list[int]:
    w, d = region[2] - region[0] - 2 * radius, region[3] - region[1] - 2 * radius
    return [max(0, int(length / step)) for length in (d, w, d, w)]


def rounded_ring(region: Region, inset: float, radius: float, corner: int, cuts: list[int]) -> list[tuple[float, float, float]]:
    x0, y0, x1, y1 = region[0] + inset, region[1] + inset, region[2] - inset, region[3] - inset
    r = max(.002, min(radius, (x1 - x0) / 2 - .001, (y1 - y0) / 2 - .001))
    centers = ((x1 - r, y0 + r, -math.pi / 2), (x1 - r, y1 - r, 0.), (x0 + r, y1 - r, math.pi / 2), (x0 + r, y0 + r, math.pi))
    pts: list[tuple[float, float, float]] = []
    for index, (cx, cy, start) in enumerate(centers):
        for k in range(corner + 1):
            a = start + math.pi / 2 * k / corner
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a), 1.))
        nxt = centers[(index + 1) % 4]
        ex = cx + r * math.cos(start + math.pi / 2)
        ey = cy + r * math.sin(start + math.pi / 2)
        nx = nxt[0] + r * math.cos(nxt[2])
        ny = nxt[1] + r * math.sin(nxt[2])
        for k in range(1, cuts[index] + 1):
            t = k / (cuts[index] + 1)
            pts.append((ex + (nx - ex) * t, ey + (ny - ey) * t, 0.))
    return pts


def film(m: Model, region: Region, z0: float, top: float, seed: int, bands: bool = True) -> None:
    rng = random.Random(seed)
    corner = m.seg(4, 1)
    step = m.pick(.06, .3)
    row = m.pick(.04, .2)
    heights = [z0 + .004]
    while heights[-1] < top - .02 - row * .5:
        heights.append(min(top - .02, heights[-1] + row))
    if heights[-1] < top - .02:
        heights.append(top - .02)
    rings = [(z, 0., 1.) for z in heights] + [(top - .004, .018, .4), (top, .075, .2)]
    waves = [(rng.uniform(1.5, 5.), rng.uniform(4., 11.), rng.uniform(0., 6.3)) for _ in range(4)]
    piece = bmesh.new()
    grid: list[list[bmesh.types.BMVert]] = []
    cuts = ring_cuts(region, .035, step)
    base = rounded_ring(region, 0., .035, corner, cuts)
    for z, inset, gain in rings:
        ring = rounded_ring(region, inset, .035 + inset * .5, corner, cuts)
        verts = []
        perimeter = 0.
        for i, (x, y, at_corner) in enumerate(ring):
            if i:
                perimeter += math.hypot(x - ring[i - 1][0], y - ring[i - 1][1])
            wobble = sum(math.sin(f * perimeter + g * z + p) for f, g, p in waves) / len(waves)
            pull = (.0035 + .0035 * wobble) * gain * (.35 if at_corner else 1.)
            nx, ny = base[i][0] - (region[0] + region[2]) / 2, base[i][1] - (region[1] + region[3]) / 2
            norm = math.hypot(nx, ny) or 1.
            px = min(region[2], max(region[0], x - nx / norm * pull))
            py = min(region[3], max(region[1], y - ny / norm * pull))
            verts.append(piece.verts.new((px, py, z)))
        grid.append(verts)
    alt: dict[bmesh.types.BMFace, tuple[str, str]] = {}
    count = len(base)
    for r in range(len(grid) - 1):
        low, high = grid[r], grid[r + 1]
        zmid = (rings[r][0] + rings[r + 1][0]) / 2
        for i in range(count):
            j = (i + 1) % count
            face = piece.faces.new((low[i], low[j], high[j], high[i]))
            s = i / count
            opaque = (zmid < z0 + .2 or zmid > top - .1
                      or (zmid + .07 * math.sin(2 * math.pi * s * 2 + seed)) % .34 < .12) if bands else zmid > top - .03
            if opaque:
                alt[face] = (FILM if r % 3 else shade(FILM, .94), "plastic")
    m.merge(piece, FILM_CLEAR, "clear", alt=alt, recalc=False)


def wrapped_load(m: Model, region: Region, z0: float, top: float, seed: int, rich: bool = True) -> None:
    rng = random.Random(seed)
    if m.far:
        m.box((region[0], region[1], z0), (region[2], region[3], top), FILM, "plastic")
        return
    inner = shrink(region, .012)
    load_top = top - .01
    mixed_inner(m, inner, z0, load_top, rng)
    film(m, region, z0, load_top + .006, seed)
    if m.hero:
        faces = box_faces(Vector((region[0] + .0012, region[1] + .0012, z0)), Vector((region[2] - .0012, region[3] - .0012, top)))
        s = faces["front"]
        u0 = rng.uniform(-s.half + .05, s.half - .25)
        sticker(m, s, u0, (top - z0) * .55, u0 + .16, (top - z0) * .55 + .11, rng)
        if rich:
            sticker(m, faces["right"], -.08, (top - z0) * .6, .08, (top - z0) * .6 + .1, rng, "#f3e7a8")


def sack(m: Model, cell: Region, z0: float, height: float, rotate: bool, colors: tuple[str, str], rng: random.Random,
         bounds: Region, rich: bool) -> None:
    x0, y0, x1, y1 = cell
    lx, ly = (x1 - x0, y1 - y0) if not rotate else (y1 - y0, x1 - x0)
    a, b, c = lx / 2, ly / 2, height / 1.75
    rings, segs = (m.seg(12, 5), m.seg(28, 12)) if rich else (m.seg(7, 3), m.seg(16, 8))
    e1, e2 = .55, .28
    yaw = rng.uniform(-.05, .05) + (math.pi / 2 if rotate else 0.)
    frame = Matrix.Translation(((x0 + x1) / 2, (y0 + y1) / 2, z0)) @ Matrix.Rotation(yaw, 4, "Z")
    piece = bmesh.new()

    def power(value: float, e: float) -> float:
        return math.copysign(abs(value) ** e, value)

    def shape(x: float, y: float, z: float) -> Vector:
        r2 = min(1., (x / a) ** 2 + (y / b) ** 2)
        lift = c * .75 + (z * (1 - .32 * r2) if z > 0 else z * .75 * (1 - .15 * r2))
        squeeze = 1 - rng.uniform(0., .012)
        return frame @ Vector((x * squeeze, y * squeeze, lift + (rng.uniform(-.004, .004) if z > 0 else 0.)))

    bands = []
    for i in range(1, rings):
        theta = -math.pi / 2 + math.pi * i / rings
        ct, st = power(math.cos(theta), e1), power(math.sin(theta), e1)
        ring = []
        for k in range(segs):
            phi = 2 * math.pi * k / segs
            ring.append(piece.verts.new(shape(a * ct * power(math.cos(phi), e2), b * ct * power(math.sin(phi), e2), c * st)))
        bands.append(ring)
    south = piece.verts.new(frame @ Vector((0., 0., 0.)))
    north = piece.verts.new(frame @ Vector((0., 0., c * 1.75)))
    alt: dict[bmesh.types.BMFace, tuple[str, str]] = {}
    inverse = frame.inverted()
    for k in range(segs):
        j = (k + 1) % segs
        piece.faces.new((south, bands[0][j], bands[0][k]))
        piece.faces.new((north, bands[-1][k], bands[-1][j]))
        for low, high in zip(bands, bands[1:]):
            face = piece.faces.new((low[k], low[j], high[j], high[k]))
            center = inverse @ face.calc_center_median()
            if center.z > c * 1.2 and abs(center.x) < a * .2:
                alt[face] = (colors[1], "fabric")
            elif center.z > c * 1.2 and a * .4 < center.x < a * .75 and abs(center.y) < b * .45:
                alt[face] = (WHITE, "label")
    for v in piece.verts:
        v.co.x = min(bounds[2], max(bounds[0], v.co.x))
        v.co.y = min(bounds[3], max(bounds[1], v.co.y))
    m.merge(piece, colors[0], "fabric", alt=alt)
    if not m.hero:
        return
    if not rich:
        center = frame @ Vector((a - .02, 0., c * .75))
        m.block((.012, ly * .62, .014), Matrix.Translation(center) @ Matrix.Rotation(yaw, 4, "Z"), shade(colors[0], .82),
                "fabric")
        return
    seam = shade(colors[0], .82)
    for sx in (-1, 1):
        center = frame @ Vector((sx * (a - .02), 0., c * .75))
        m.block((.012, ly * .62, .014), Matrix.Translation(center) @ Matrix.Rotation(yaw, 4, "Z"), seam, "fabric")
        for k in range(9):
            t = (k - 4) / 4 * ly * .27
            p = frame @ Vector((sx * (a - .0135), t, c * .75 + .0075))
            m.block((.008, .004, .0012), Matrix.Translation(p) @ Matrix.Rotation(yaw, 4, "Z"), shade(colors[0], .55), "fabric")


def sack_load(m: Model, region: Region, z0: float, top: float, seed: int, rich: bool = True) -> None:
    rng = random.Random(seed)
    colors = SACKS[seed % len(SACKS)]
    if m.far:
        m.box((region[0] + .02, region[1] + .02, z0), (region[2] - .02, region[3] - .02, top), colors[0], "fabric")
        return
    layers = max(1, round((top - z0) / .14))
    lh = (top - z0) / layers
    m.box((region[0] + .035, region[1] + .035, z0), (region[2] - .035, region[3] - .035, top - .045), shade(colors[0], .45),
          "fabric")
    x0, y0, x1, y1 = region
    long_, short = (x1 - x0) / 2, (x1 - x0) / 3
    for k in range(layers):
        flip = k % 2 == 1
        zone = (y1 - short, y1) if flip else (y0, y0 + short)
        rest = (y0, y1 - short) if flip else (y0 + short, y1)
        z = z0 + k * lh
        for i in range(2):
            sack(m, (x0 + i * long_, zone[0], x0 + (i + 1) * long_, zone[1]), z, lh, False, colors, rng, region, rich)
        for i in range(3):
            sack(m, (x0 + i * short, rest[0], x0 + (i + 1) * short, rest[1]), z, lh, True, colors, rng, region, rich)


def rack_load(m: Model, kind: str, region: Region, z0: float, top: float, seed: int) -> None:
    if kind == "cartons":
        carton_load(m, region, z0, top, seed, rich=False, strap_count=0)
    elif kind == "wrapped":
        wrapped_load(m, region, z0, top, seed, rich=False)
    elif kind == "sacks":
        sack_load(m, region, z0, top, seed, rich=False)


def lathe(m: Model, cx: float, cy: float, z0: float, profile: list[tuple[float, float]], segments: int, color: str,
          part: str, worn_rings: list[int]) -> None:
    piece = bmesh.new()
    rings = []
    for r, z in profile[1:-1]:
        rings.append([piece.verts.new((cx + r * math.cos(2 * math.pi * k / segments),
                                       cy + r * math.sin(2 * math.pi * k / segments), z0 + z)) for k in range(segments)])
    bottom = piece.verts.new((cx, cy, z0 + profile[0][1]))
    top = piece.verts.new((cx, cy, z0 + profile[-1][1]))
    edges: list[bmesh.types.BMFace] = []
    for k in range(segments):
        j = (k + 1) % segments
        piece.faces.new((bottom, rings[0][j], rings[0][k]))
        piece.faces.new((top, rings[-1][k], rings[-1][j]))
        for index, (low, high) in enumerate(zip(rings, rings[1:])):
            face = piece.faces.new((low[k], low[j], high[j], high[k]))
            if index in worn_rings:
                edges.append(face)
    m.merge(piece, color, part, edges)


def arc_plate(m: Model, cx: float, cy: float, radius: float, a0: float, a1: float, z0: float, z1: float, thick: float,
              color: str, part: str) -> None:
    piece = bmesh.new()
    count = max(2, int((a1 - a0) * radius / .025))
    sections = []
    for i in range(count + 1):
        a = a0 + (a1 - a0) * i / count
        ca, sa = math.cos(a), math.sin(a)
        sections.append([piece.verts.new((cx + r * ca, cy + r * sa, z)) for r, z in
                         ((radius, z0), (radius + thick, z0), (radius + thick, z1), (radius, z1))])
    for lo, hi in zip(sections, sections[1:]):
        for k in range(4):
            j = (k + 1) % 4
            piece.faces.new((lo[k], lo[j], hi[j], hi[k]))
    piece.faces.new(sections[0])
    piece.faces.new(list(reversed(sections[-1])))
    m.merge(piece, color, part)


def curved_prism(m: Model, cx: float, cy: float, radius: float, angle: float, z: float, pts: list[tuple[float, float]],
                 d0: float, d1: float, color: str, part: str) -> None:
    piece = bmesh.new()

    def place(u: float, v: float, d: float) -> Vector:
        a = angle + u / radius
        return Vector((cx + (radius + d) * math.cos(a), cy + (radius + d) * math.sin(a), z + v))

    outer = [piece.verts.new(place(u, v, d1)) for u, v in pts]
    inner = [piece.verts.new(place(u, v, d0)) for u, v in pts]
    piece.faces.new(outer)
    piece.faces.new(inner)
    for i in range(len(pts)):
        j = (i + 1) % len(pts)
        piece.faces.new((outer[i], outer[j], inner[j], inner[i]))
    m.merge(piece, color, part)


def drum_profile(height: float) -> list[tuple[float, float]]:
    body, rim = .286, .2925
    bottom = [(0., .012), (.27, .012), (.276, .002), (.284, 0.), (rim, .006), (rim, .02), (body, .028)]
    middle = [(body, .11 - .009), (body + .0035, .11), (body, .11 + .009)]
    for zh in (height / 3, height * 2 / 3):
        middle += [(body, zh - .024), (rim, zh - .011), (rim, zh + .011), (body, zh + .024)]
    middle += [(body, height - .11 - .009), (body + .0035, height - .11), (body, height - .11 + .009)]
    lid = height - .012
    top = [(body, height - .028), (rim, height - .02), (rim, height - .006), (.284, height), (.276, height), (.27, lid),
           (.212, lid), (.207, lid + .004), (.197, lid + .004), (.192, lid), (0., lid)]
    return bottom + middle + top


def bung(m: Model, x: float, y: float, z: float, radius: float, seal: str) -> None:
    m.cylinder((x, y, z + .0025), "Z", radius * 1.3, .005, ZINC, "metal", m.seg(16, 8), bevel=m.pick(.0008, 0.))
    m.cylinder((x, y, z + .009), "Z", radius, .008, shade(ZINC, .85), "metal", 8)
    if m.hero:
        m.cylinder((x, y, z + .0145), "Z", radius * .82, .003, seal, "plastic", 12)
        m.block((radius * 1.2, radius * .3, .0016), Matrix.Translation((x, y, z + .0165)), shade(seal, .7), "plastic")


def drum(m: Model, cx: float, cy: float, z0: float, height: float, color: str, rng: random.Random, facing: float) -> None:
    profile = drum_profile(height)
    worn = [i for i, (r, _) in enumerate(profile[1:-1]) if r > .29]
    lathe(m, cx, cy, z0, profile, m.seg(56, 14), color, "paint", worn)
    lid = z0 + height - .012
    turn = rng.uniform(0., math.tau)
    bung(m, cx + .19 * math.cos(turn), cy + .19 * math.sin(turn), lid, .028, GOLD)
    bung(m, cx - .19 * math.cos(turn), cy - .19 * math.sin(turn), lid, .015, TEAL)
    if m.far:
        return
    lo, hi = z0 + height * .36, z0 + height * .6
    arc_plate(m, cx, cy, .2862, facing - .42, facing + .42, lo, hi, .0008, WHITE, "label")
    if not m.hero:
        return
    zc = (lo + hi) / 2
    r = .287
    diamond = [(0., .042), (.042, 0.), (0., -.042), (-.042, 0.)]
    inner = [(u * .8, v * .8) for u, v in diamond]
    for offset, ink in ((-.07, GHS_RED), (.07, GHS_RED)):
        curved_prism(m, cx, cy, r, facing + offset / r, zc + .01, diamond, 0., .0008, ink, "label")
        curved_prism(m, cx, cy, r, facing + offset / r, zc + .01, inner, .0008, .0012, WHITE, "label")
        curved_prism(m, cx, cy, r, facing + offset / r, zc + .01,
                     [(-.004, .018), (.004, .018), (.003, -.006), (-.003, -.006)], .0012, .0016, BLACK, "label")
        curved_prism(m, cx, cy, r, facing + offset / r, zc + .01, [(-.004, -.012), (.004, -.012), (.004, -.019),
                                                                    (-.004, -.019)], .0012, .0016, BLACK, "label")
    for k in range(4):
        width = rng.uniform(.08, .2)
        curved_prism(m, cx, cy, r, facing, lo + .012 + k * .014,
                     [(-.1, 0.), (-.1 + width, 0.), (-.1 + width, .006), (-.1, .006)], 0., .0006, INK, "label")
    curved_prism(m, cx, cy, r, facing, hi - .03, [(-.12, 0.), (.12, 0.), (.12, .018), (-.12, .018)], 0., .0006, TEAL,
                 "label")
    back = facing + math.pi
    code = f"{rng.randrange(10)}{rng.randrange(10)}-{rng.randrange(10)}{rng.randrange(10)}"
    size = .045
    u = -text_width(code, size) / 2
    for u0, v0, u1, v1 in segment_bars(code, u, 0., size):
        curved_prism(m, cx, cy, .286, back, z0 + height * .48, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)], 0., .0007,
                     WHITE, "label")
    u = -text_width("200L", .06) / 2
    for u0, v0, u1, v1 in segment_bars("200L", u, 0., .06):
        curved_prism(m, cx, cy, .286, back, z0 + height * .55, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)], 0., .0007,
                     WHITE, "label")


def drum_strap(m: Model, centers: list[tuple[float, float]], radius: float, z: float, color: str) -> None:
    arc = m.seg(10, 3)
    pts: list[Vector] = []
    starts = {(1, -1): -math.pi / 2, (1, 1): 0., (-1, 1): math.pi / 2, (-1, -1): math.pi}
    for key in ((1, -1), (1, 1), (-1, 1), (-1, -1)):
        cx, cy = centers[[(1, -1), (1, 1), (-1, 1), (-1, -1)].index(key)]
        for k in range(arc + 1):
            a = starts[key] + math.pi / 2 * k / arc
            pts.append(Vector((cx + radius * math.cos(a), cy + radius * math.sin(a), z)))
    for i, a in enumerate(pts):
        b = pts[(i + 1) % len(pts)]
        direction = b - a
        if direction.length < 1e-6:
            continue
        normal = Vector((direction.y, -direction.x, 0.)).normalized()
        m.band(a, b, normal, .016, .0012, color, "plastic")


def pallet_cartons(m: Model, w: float, d: float, h: float, straps: int = 2, tone: int = 0, seed: int = 11) -> None:
    pallet(m, w, d, 0., PALLET_H)
    carton_load(m, (-w / 2, -d / 2, w / 2, d / 2), PALLET_H, h, seed, True, straps, tone)


def pallet_wrapped(m: Model, w: float, d: float, h: float, seed: int = 23) -> None:
    pallet(m, w, d, 0., PALLET_H, "#a98250", "#8d6a3e")
    wrapped_load(m, (-w / 2, -d / 2, w / 2, d / 2), PALLET_H, h, seed)


def pallet_sacks(m: Model, w: float, d: float, h: float, seed: int = 31) -> None:
    pallet(m, w, d, 0., PALLET_H, "#b3895a", "#93693d")
    sack_load(m, (-w / 2, -d / 2, w / 2, d / 2), PALLET_H, h, seed)


def pallet_drums(m: Model, w: float, d: float, h: float, seed: int = 47) -> None:
    rng = random.Random(seed)
    pallet(m, w, d, 0., PALLET_H, "#a07a4b", "#86643c")
    height = h - PALLET_H - .006
    pitch = (w / 2) * .5
    centers = [(pitch, -pitch), (pitch, pitch), (-pitch, pitch), (-pitch, -pitch)]
    for (cx, cy), color in zip(centers, DRUMS):
        facing = math.atan2(cy, cx)
        drum(m, cx, cy, PALLET_H, height, color, rng, facing)
        m.solid((cx - .2925, cy - .2925, PALLET_H), (cx + .2925, cy + .2925, h))
    m.solid((-w / 2, -d / 2, 0.), (w / 2, d / 2, PALLET_H))
    for z in (PALLET_H + height * .2, PALLET_H + height * .74):
        drum_strap(m, centers, .2868, z, STRAP)
        if not m.far:
            m.buckle(Vector((0., -pitch - .2868 - .0012, z)), -Y, Z, ZINC)


SPECS = (
    Spec("pallet_cartons", "obstacle", "warehouse", (1.2, 1., 1.25), pallet_cartons, "pallet", "pallet_load",
         "interlocked_cartons"),
    Spec("pallet_cartons_low", "obstacle", "warehouse", (1.2, 1., .75), pallet_cartons, "pallet", "pallet_load",
         "low_cartons", options=(("straps", 1), ("tone", 2), ("seed", 17))),
    Spec("pallet_wrapped", "obstacle", "warehouse", (1.2, 1., 1.5), pallet_wrapped, "pallet", "pallet_load",
         "stretch_wrapped"),
    Spec("pallet_sacks", "obstacle", "warehouse", (1.2, 1., .98), pallet_sacks, "pallet", "pallet_load", "sacks"),
    Spec("pallet_drums", "structure", "yard", (1.2, 1.2, 1.03), pallet_drums, "pallet", "pallet_load", "drums",
         stretch=((.95, .95, .95), (1.05, 1.05, 1.05))),
)
