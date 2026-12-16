"""Yard family: ISO shipping containers, IBC tote, forklift, hand pallet truck and panel van."""
from __future__ import annotations

import math
import random
from dataclasses import dataclass

import bmesh
from mathutils import Matrix, Vector

from minimac_kit import (BLACK, HAZARD_YELLOW, INK, RUBBER, ZINC, Model, Side, Spec, box_sides, corner_hi,
                         corner_lo, shade)

OXIDE, SLATE_BLUE, CONTAINER_TEAL, CONTAINER_GREY = "#8c3b2e", "#3d5a73", "#2f6b6a", "#7d8589"
RUST = ("#7b4a2c", "#6a3f27", "#94603b", "#5a3a26")
CAVITY, SEAL, STENCIL, HARDWARE, PLATE = "#111518", "#15191c", "#e4e8e3", "#8e979b", "#b3bcc0"

FONT = {
    "0": ".###.|#...#|#..##|#.#.#|##..#|#...#|.###.", "1": "..#..|.##..|..#..|..#..|..#..|..#..|.###.",
    "2": ".###.|#...#|....#|...#.|..#..|.#...|#####", "3": "####.|....#|....#|.###.|....#|....#|####.",
    "4": "...#.|..##.|.#.#.|#..#.|#####|...#.|...#.", "5": "#####|#....|####.|....#|....#|#...#|.###.",
    "6": "..##.|.#...|#....|####.|#...#|#...#|.###.", "7": "#####|....#|...#.|..#..|.#...|.#...|.#...",
    "8": ".###.|#...#|#...#|.###.|#...#|#...#|.###.", "9": ".###.|#...#|#...#|.####|....#|...#.|.##..",
    "A": ".###.|#...#|#...#|#####|#...#|#...#|#...#", "B": "####.|#...#|#...#|####.|#...#|#...#|####.",
    "C": ".###.|#...#|#....|#....|#....|#...#|.###.", "D": "####.|#...#|#...#|#...#|#...#|#...#|####.",
    "E": "#####|#....|#....|####.|#....|#....|#####", "F": "#####|#....|#....|####.|#....|#....|#....",
    "G": ".###.|#...#|#....|#.###|#...#|#...#|.####", "H": "#...#|#...#|#...#|#####|#...#|#...#|#...#",
    "I": ".###.|..#..|..#..|..#..|..#..|..#..|.###.", "K": "#...#|#..#.|#.#..|##...|#.#..|#..#.|#...#",
    "L": "#....|#....|#....|#....|#....|#....|#####", "M": "#...#|##.##|#.#.#|#.#.#|#...#|#...#|#...#",
    "N": "#...#|##..#|#.#.#|#..##|#...#|#...#|#...#", "O": ".###.|#...#|#...#|#...#|#...#|#...#|.###.",
    "P": "####.|#...#|#...#|####.|#....|#....|#....", "R": "####.|#...#|#...#|####.|#.#..|#..#.|#...#",
    "S": ".####|#....|#....|.###.|....#|....#|####.", "T": "#####|..#..|..#..|..#..|..#..|..#..|..#..",
    "U": "#...#|#...#|#...#|#...#|#...#|#...#|.###.", "V": "#...#|#...#|#...#|#...#|#...#|.#.#.|..#..",
    "W": "#...#|#...#|#...#|#.#.#|#.#.#|##.##|#...#", "X": "#...#|#...#|.#.#.|..#..|.#.#.|#...#|#...#",
    "Y": "#...#|#...#|.#.#.|..#..|..#..|..#..|..#..", ".": ".....|.....|.....|.....|.....|.##..|.##..",
    "-": ".....|.....|.....|#####|.....|.....|.....", "/": "....#|....#|...#.|..#..|.#...|#....|#....",
}

Stain = tuple[float, float, float, float, str]
Cell = tuple[float, float, float, float]


def glyph_cells(rows: str) -> list[tuple[int, int, int, int]]:
    lines = rows.split("|") + ["....."]
    open_runs: dict[tuple[int, int], int] = {}
    cells: list[tuple[int, int, int, int]] = []
    for r, line in enumerate(lines):
        runs: list[tuple[int, int]] = []
        c = 0
        while c < len(line):
            if line[c] != "#":
                c += 1
                continue
            start = c
            while c < len(line) and line[c] == "#":
                c += 1
            runs.append((start, c))
        for run in list(open_runs):
            if run not in runs:
                cells.append((run[0], run[1], open_runs.pop(run), r))
        for run in runs:
            open_runs.setdefault(run, r)
    return cells


def text_cells(text: str, size: float) -> list[Cell]:
    cell = size / 7
    out: list[Cell] = []
    for i, ch in enumerate(text):
        if ch == " ":
            continue
        if ch not in FONT:
            raise ValueError(f"No glyph for {ch!r}")
        x = i * 6 * cell
        for c0, c1, r0, r1 in glyph_cells(FONT[ch]):
            out.append((x + c0 * cell, x + c1 * cell, size - r1 * cell, size - r0 * cell))
    return out


def text_width(text: str, size: float) -> float:
    return (6 * len(text) - 1) * size / 7


def stencil(m: Model, side: Side, text: str, u: float, v: float, size: float, depth: float, color: str) -> None:
    for u0, u1, v0, v1 in text_cells(text, size):
        m.plate(side, u + u0, v + v0, u + u1, v + v1, depth - .0012, depth, color, "label")


def inward(edge: float, near: float, far: float) -> tuple[float, float]:
    sign = 1. if edge > 0 else -1.
    a, b = edge - sign * near, edge - sign * far
    return min(a, b), max(a, b)


def face_side(center: Vector, normal: Vector, up: Vector, half: float) -> Side:
    return Side(center, up.cross(normal), up, normal, half)


@dataclass(frozen=True)
class Wall:
    side: Side
    across: bool
    profile: tuple[tuple[float, float], ...]
    b0: float
    b1: float
    dents: tuple[tuple[float, float, float, float], ...] = ()

    def point(self, a: float, b: float, depth: float) -> Vector:
        return self.side.at(b, a, depth) if self.across else self.side.at(a, b, depth)

    def base(self, a: float) -> float:
        for (a0, d0), (a1, d1) in zip(self.profile, self.profile[1:]):
            if a <= a1:
                return d0 if a1 - a0 < 1e-9 else d0 + (d1 - d0) * (a - a0) / (a1 - a0)
        return self.profile[-1][1]

    def back(self) -> float:
        return max(d for _, d in self.profile) + .004

    def depth(self, a: float, b: float) -> float:
        push = 0.
        for da, db, radius, amount in self.dents:
            dist = math.hypot(a - da, b - db)
            if dist < radius:
                push += amount * (1 - (dist / radius) ** 2) ** 2
        return min(self.base(a) + push, self.back() - .0012)


def rounded(points: list[tuple[float, float]], bend: float) -> list[tuple[float, float]]:
    out = [points[0]]
    for prev, here, nxt in zip(points, points[1:], points[2:]):
        la, lb = math.dist(prev, here), math.dist(here, nxt)
        r = min(bend, .45 * la, .45 * lb)
        q1 = (here[0] + (prev[0] - here[0]) * r / la, here[1] + (prev[1] - here[1]) * r / la)
        q2 = (here[0] + (nxt[0] - here[0]) * r / lb, here[1] + (nxt[1] - here[1]) * r / lb)
        mid = (.25 * q1[0] + .5 * here[0] + .25 * q2[0], .25 * q1[1] + .5 * here[1] + .25 * q2[1])
        out += [q1, mid, q2]
    out.append(points[-1])
    return out


def corrugation(a0: float, a1: float, pitch: float, d0: float, d1: float, bend: float, outer: float = .26,
                inner: float = .245) -> tuple[tuple[float, float], ...]:
    cycles = max(1, round((a1 - a0) / pitch))
    p = (a1 - a0) / cycles
    fo, fi = outer * p, inner * p
    slope = (p - fo - fi) / 2
    points = [(a0, d0)]
    for k in range(cycles):
        a = a0 + k * p
        points += [(a + fo / 2, d0), (a + fo / 2 + slope, d1), (a + fo / 2 + slope + fi, d1), (a + p - fo / 2, d0)]
    points.append((a1, d0))
    return tuple(rounded(points, bend)) if bend > 0 else tuple(points)


def corrugated(m: Model, wall: Wall, rows: int, color: str, part: str = "paint", stains: tuple[Stain, ...] = ()) -> None:
    piece = bmesh.new()
    profile = wall.profile
    count = len(profile)
    back = wall.back()
    peak = min(d for _, d in profile) + .001
    layers = [wall.b0 + (wall.b1 - wall.b0) * j / rows for j in range(rows + 1)]
    grid = []
    for b in layers:
        row = [piece.verts.new(wall.point(a, b, wall.depth(a, b))) for a, _ in profile]
        row += [piece.verts.new(wall.point(profile[-1][0], b, back)), piece.verts.new(wall.point(profile[0][0], b, back))]
        grid.append(row)
    size = count + 2
    alt: dict[bmesh.types.BMFace, tuple[str, str]] = {}
    edges: list[bmesh.types.BMFace] = []
    for j in range(rows):
        bm = (layers[j] + layers[j + 1]) / 2
        for i in range(size):
            k = (i + 1) % size
            face = piece.faces.new((grid[j][i], grid[j][k], grid[j + 1][k], grid[j + 1][i]))
            if i >= count - 1:
                continue
            if m.hero and (profile[i][1] <= peak) != (profile[i + 1][1] <= peak):
                edges.append(face)
            am = (profile[i][0] + profile[i + 1][0]) / 2
            for a0, a1, s0, s1, stain in stains:
                if a0 <= am <= a1 and s0 <= bm <= s1:
                    alt[face] = (stain, part)
                    break
    piece.faces.new(grid[0])
    piece.faces.new(list(reversed(grid[-1])))
    m.merge(piece, color, part, edges, alt)


def ribbon(m: Model, wall: Wall, a0: float, a1: float, b0: float, b1: float, color: str, lift: float = .0012) -> None:
    cuts = [a0] + [a for a, _ in wall.profile if a0 + 1e-6 < a < a1 - 1e-6] + [a1]
    piece = bmesh.new()
    rings = []
    for b in (b0, b1):
        outer = [piece.verts.new(wall.point(a, b, wall.depth(a, b) - lift)) for a in cuts]
        inner = [piece.verts.new(wall.point(a, b, wall.depth(a, b) + .0004)) for a in cuts]
        rings.append((outer, inner))
    (o0, i0), (o1, i1) = rings
    for k in range(len(cuts) - 1):
        piece.faces.new((o0[k], o0[k + 1], o1[k + 1], o1[k]))
        piece.faces.new((i0[k], i1[k], i1[k + 1], i0[k + 1]))
    piece.faces.new((o0[0], o1[0], i1[0], i0[0]))
    piece.faces.new((o0[-1], i0[-1], i1[-1], o1[-1]))
    piece.faces.new(o0 + list(reversed(i0)))
    piece.faces.new(o1 + list(reversed(i1)))
    m.merge(piece, color, "label")


def wall_text(m: Model, wall: Wall, text: str, u: float, v: float, size: float, color: str = STENCIL) -> None:
    for u0, u1, v0, v1 in text_cells(text, size):
        if wall.across:
            ribbon(m, wall, v + v0, v + v1, u + u0, u + u1, color)
        else:
            ribbon(m, wall, u + u0, u + u1, v + v0, v + v1, color)


def dents_for(rng: random.Random, a0: float, a1: float, b0: float, b1: float, count: int, radius: tuple[float, float],
              depth: tuple[float, float]) -> tuple[tuple[float, float, float, float], ...]:
    return tuple((rng.uniform(a0, a1), rng.uniform(b0, b1), rng.uniform(*radius), rng.uniform(*depth))
                 for _ in range(count))


def rust_streaks(rng: random.Random, a0: float, a1: float, b0: float, b1: float, count: int) -> tuple[Stain, ...]:
    out: list[Stain] = []
    for _ in range(count):
        a = rng.uniform(a0 + .1, a1 - .1)
        half = rng.uniform(.014, .05)
        length = rng.uniform(.25, (b1 - b0) * .8)
        color = RUST[rng.randrange(3)]
        out.append((a - half, a + half, b1 - length * .45, b1, color))
        out.append((a - half * .6, a + half * .6, b1 - length, b1 - length * .45, shade(color, 1.12)))
    for _ in range(count // 2):
        a = rng.uniform(a0 + .2, a1 - .2)
        out.append((a - rng.uniform(.05, .2), a + rng.uniform(.05, .2), b0, b0 + rng.uniform(.06, .25), RUST[3]))
    return tuple(out)


def patches(rng: random.Random, a0: float, a1: float, b0: float, b1: float, count: int) -> tuple[Stain, ...]:
    out: list[Stain] = []
    for _ in range(count):
        a, b = rng.uniform(a0, a1), rng.uniform(b0, b1)
        ra, rb = rng.uniform(.08, .3), rng.uniform(.08, .3)
        out.append((a - ra, a + ra, b - rb, b + rb, RUST[rng.randrange(4)]))
    return tuple(out)


def stadium_half(half_a: float, half_b: float, sign: int, steps: int) -> list[tuple[float, float]]:
    points = []
    for k in range(steps + 1):
        t = math.pi / 2 * k / steps
        points.append((half_a - half_b + half_b * math.cos(t), sign * half_b * math.sin(t)))
    for k in range(steps + 1):
        t = math.pi / 2 + math.pi / 2 * k / steps
        points.append((-half_a + half_b + half_b * math.cos(t), sign * half_b * math.sin(t)))
    return points


def aperture(m: Model, side: Side, hu: float, hv: float, half_a: float, half_b: float, thick: float, color: str) -> None:
    steps = m.seg(5, 2)
    for sign in (1, -1):
        rim = [(-hu, 0.), (-hu, sign * hv), (hu, sign * hv), (hu, 0.)] + stadium_half(half_a, half_b, sign, steps)
        m.face_prism(side, rim, 0., thick, color, "paint")


def casting(m: Model, center: tuple[float, float, float], sx: int, sy: int, top: bool, color: str) -> None:
    half = (.089, .081, .059)
    c = Vector(center)
    lo, hi = c - Vector(half), c + Vector(half)
    if not m.hero:
        m.box(tuple(lo), tuple(hi), color, "paint", .004)
        return
    t = .011
    m.box(tuple(lo + Vector((t, t, t))), tuple(hi - Vector((t, t, t))), CAVITY, "metal")
    holes = {0: (.034, .028), 1: (.039, .025), 2: (.062, .032)}
    for axis, sign in ((0, sx), (0, -sx), (1, sy), (1, -sy), (2, 1), (2, -1)):
        n = Vector((0., 0., 0.))
        n[axis] = float(sign)
        up = Vector((0., 1., 0.)) if axis == 2 else Vector((0., 0., 1.))
        hu = half[1] if axis == 0 else half[0]
        hv = half[1] if axis == 2 else half[2]
        side = face_side(c + n * half[axis], n, up, hu)
        outer = (axis < 2 and sign == (sx if axis == 0 else sy)) or (axis == 2 and top and sign > 0)
        if outer:
            aperture(m, side, hu, hv, *holes[axis], t, color)
            continue
        a, b = side.at(-hu, -hv, 0.), side.at(hu, hv, t)
        m.box(corner_lo(a, b), corner_hi(a, b), color, "paint", .003)


def corner_post(m: Model, xe: float, ye: float, z0: float, z1: float, color: str) -> None:
    parts = (((.02, .15), (.02, .14)), ((.004, .045), (.004, .045)), ((.115, .15), (.004, .03)),
             ((.004, .03), (.105, .14)))
    for k, ((xn, xf), (yn, yf)) in enumerate(parts):
        x0, x1 = inward(xe, xn, xf)
        y0, y1 = inward(ye, yn, yf)
        if k == 1:
            m.panel((x0, y0, z0), (x1, y1, z1), color, dents=2)
        else:
            m.box((x0, y0, z0), (x1, y1, z1), color, "paint", .004)


def rivet_head(m: Model, s: Side, u: float, v: float, depth: float, color: str = ZINC) -> None:
    if m.hero:
        m.cylinder(s.at(u, v, depth - .0008), s.n, .0038, .0016, color, "metal", 8, top=.0024)


def bottom_rail(m: Model, s: Side, hw: float, frame: str, pockets: float) -> None:
    lo, hi = .0125, .17
    holes = [(-pockets - .1775, -pockets + .1775), (pockets - .1775, pockets + .1775)] if pockets > 0 else []
    cuts = [-hw + .178] + [x for hole in holes for x in hole] + [hw - .178]
    for k in range(0, len(cuts), 2):
        m.side_panel(s, cuts[k], lo, cuts[k + 1], hi, .004, .055, frame, dents=2)
    strap = shade(frame, .92)
    for u0, u1 in holes:
        m.side_panel(s, u0, lo, u1, .025, .004, .055, frame, dents=0)
        m.side_panel(s, u0, .14, u1, hi, .004, .055, frame, dents=0)
        m.plate(s, u0, .025, u1, .14, .03, .06, CAVITY, "paint")
        m.plate(s, u0 - .03, .14, u1 + .03, .2, .0015, .004, strap, "paint", m.pick(.0012, 0.))
        for a0, a1 in ((u0 - .03, u0), (u1, u1 + .03)):
            m.plate(s, a0, lo, a1, .2, .0015, .004, strap, "paint", m.pick(.0012, 0.))
        if m.hero:
            m.plate(s, u0 + .004, .025, u1 - .004, .029, .004, .03, shade(frame, .6), "paint")
            for u in (u0 - .015, u1 + .015):
                for v in (.04, .1, .17):
                    rivet_head(m, s, u, v, .0015)


def vent(m: Model, s: Side, u: float, v: float, color: str) -> None:
    m.plate(s, u - .09, v - .06, u + .09, v + .06, .004, .03, color, "paint", m.pick(.003, .002))
    if not m.hero:
        return
    for k in range(6):
        vv = v - .045 + k * .018
        m.plate(s, u - .075, vv - .005, u + .075, vv + .005, .0016, .004, shade(color, .6), "paint", .001)
    for du in (-.08, .08):
        for dv in (-.05, .05):
            rivet_head(m, s, u + du, v + dv, .004)


def long_side(m: Model, s: Side, hw: float, h: float, color: str, frame: str, code: str, kind: str, pockets: float,
              brand: float, rng: random.Random) -> None:
    top_v, low_v = h - .11, .17
    edge = hw - .15
    profile = corrugation(-edge, edge, .278, .006, .036, m.pick(.012, 0.))
    dents = dents_for(rng, -edge + .3, edge - .3, low_v + .3, top_v - .3, 4, (.16, .42), (.005, .013))
    stains = rust_streaks(rng, -edge, edge, low_v, top_v, 10)
    wall = Wall(s, False, profile, low_v, top_v, dents if m.hero else ())
    corrugated(m, wall, m.seg(34, 1), color, stains=stains if m.hero else ())
    m.side_panel(s, -hw + .178, top_v, hw - .178, h - .006, .004, .07, frame, dents=3)
    bottom_rail(m, s, hw, frame, pockets)
    for u in (-hw + .3, hw - .3):
        vent(m, s, u, h - .25, frame)
    if not m.hero:
        return
    left = hw - .5 - text_width(code, .1)
    wall_text(m, wall, code, left, top_v - .16, .1)
    wall_text(m, wall, kind, left, top_v - .3, .1)
    wall_text(m, wall, "MINIMAC", -text_width("MINIMAC", brand) / 2, 1.05, brand)


def closed_end(m: Model, s: Side, hd: float, h: float, color: str, frame: str, code: str, rng: random.Random) -> None:
    edge = hd - .14
    top_v, low_v = h - .11, .15
    profile = corrugation(-edge, edge, .29, .006, .036, m.pick(.012, 0.))
    dents = dents_for(rng, -edge + .2, edge - .2, low_v + .3, top_v - .3, 2, (.15, .3), (.005, .011))
    stains = rust_streaks(rng, -edge, edge, low_v, top_v, 4)
    wall = Wall(s, False, profile, low_v, top_v, dents if m.hero else ())
    corrugated(m, wall, m.seg(34, 1), color, stains=stains if m.hero else ())
    m.side_panel(s, -hd + .162, top_v, hd - .162, h - .006, .004, .1, frame, dents=2)
    m.side_panel(s, -hd + .162, .0125, hd - .162, low_v, .004, .1, frame, dents=2)
    if m.hero:
        wall_text(m, wall, code, -text_width(code, .09) / 2, top_v - .2, .09)


def door_leaf(m: Model, s: Side, u0: float, u1: float, v0: float, v1: float, color: str, rng: random.Random) -> Wall:
    stile, top_rail, bottom_rail_h = .075, .11, .13
    m.side_panel(s, u0, v0, u1, v0 + bottom_rail_h, .03, .065, color, dents=1)
    m.side_panel(s, u0, v1 - top_rail, u1, v1, .03, .065, color, dents=1)
    for a0, a1 in ((u0, u0 + stile), (u1 - stile, u1)):
        m.side_panel(s, a0, v0 + bottom_rail_h, a1, v1 - top_rail, .03, .065, color, dents=0)
    profile = corrugation(v0 + bottom_rail_h, v1 - top_rail, .36, .031, .042, m.pick(.006, 0.), .3, .3)
    dents = dents_for(rng, v0 + .4, v1 - .4, u0 + .2, u1 - .2, 1, (.12, .25), (.003, .007))
    stains = rust_streaks(rng, v0 + bottom_rail_h, v1 - top_rail, u0 + stile, u1 - stile, 2)
    wall = Wall(s, True, profile, u0 + stile, u1 - stile, dents if m.hero else ())
    corrugated(m, wall, m.seg(14, 1), color, stains=tuple((b0, b1, a0, a1, c) for a0, a1, b0, b1, c in stains[-1:])
               if m.hero else ())
    return wall


def door_hinge(m: Model, s: Side, edge: float, toward: int, v: float, color: str) -> None:
    m.cylinder(s.at(edge - toward * .004, v, .021), s.v, .019, .11, color, "galvanised", m.seg(16, 8),
               bevel=m.pick(.002, 0.))
    b0, b1 = sorted((edge, edge + toward * .24))
    m.plate(s, b0, v - .03, b1, v + .03, .024, .031, color, "galvanised", m.pick(.002, 0.))
    l0, l1 = sorted((edge - toward * .07, edge - toward * .01))
    m.plate(s, l0, v - .05, l1, v + .05, .0025, .004, color, "galvanised", m.pick(.001, 0.))
    if not m.hero:
        return
    for dv in (-.062, .062):
        m.cylinder(s.at(edge - toward * .004, v + dv, .021), s.v, .009, .014, shade(color, .75), "metal", 10)
    for k in range(3):
        m.bolt(s.at(edge + toward * (.07 + k * .065), v, .024), s.n, size=1.3)


def keeper(m: Model, s: Side, u: float, v: float, color: str) -> None:
    m.plate(s, u - .045, v - .04, u + .045, v + .04, .002, .004, color, "galvanised", m.pick(.001, 0.))
    for du in (-.036, .036):
        m.plate(s, u + du - .006, v - .04, u + du + .006, v + .04, .0005, .004, color, "galvanised", m.pick(.001, 0.))
    m.plate(s, u - .042, v - .012, u + .042, v + .012, .0005, .0035, shade(color, .85), "galvanised", m.pick(.001, 0.))
    if m.hero:
        for du in (-.03, .03):
            for dv in (-.03, .03):
                rivet_head(m, s, u + du, v + dv, .002)


def locking_bar(m: Model, s: Side, u: float, z0: float, z1: float, guides: tuple[float, ...], handle_v: float,
                handle_dir: int, color: str) -> None:
    dc = .016
    m.cylinder(s.at(u, (z0 + z1) / 2, dc), s.v, .0125, z1 - z0, color, "galvanised", m.seg(16, 8))
    for gv in guides:
        m.plate(s, u - .02, gv - .022, u + .02, gv + .022, .001, .029, color, "galvanised", m.pick(.003, 0.))
        m.plate(s, u - .038, gv - .022, u + .038, gv + .022, .025, .03, color, "galvanised", m.pick(.0015, 0.))
        if m.hero:
            for du in (-.03, .03):
                m.bolt(s.at(u + du, gv, .025), s.n, size=.9)
    for zc in (z0 + .035, z1 - .035):
        m.plate(s, u - .012, zc - .024, u + handle_dir * .034, zc + .024, .006, .026, shade(color, .9), "galvanised",
                m.pick(.003, 0.))
        keeper(m, s, u, zc, color)
    m.cylinder(s.at(u, handle_v, dc), s.v, .0155, .11, color, "galvanised", m.seg(16, 8), bevel=m.pick(.002, 0.))
    tip = u + handle_dir * .33
    a0, a1 = sorted((u, tip))
    m.plate(s, a0, handle_v - .017, a1, handle_v + .017, .003, .017, color, "galvanised", m.pick(.004, 0.))
    r0, r1 = sorted((tip - handle_dir * .065, tip + handle_dir * .005))
    m.plate(s, r0, handle_v - .05, r1, handle_v + .05, .018, .03, shade(color, .85), "galvanised", m.pick(.002, 0.))
    if not m.hero:
        return
    c0, c1 = sorted((tip - handle_dir * .058, tip - handle_dir * .012))
    m.plate(s, c0, handle_v - .032, c1, handle_v + .032, .0008, .003, shade(color, .78), "galvanised", .001)
    m.cylinder(s.at(tip - handle_dir * .035, handle_v + .036, .008), s.v, .005, .012, shade(color, .7), "metal", 10)
    m.cylinder(s.at(tip - handle_dir * .035, handle_v - .04, .0025), s.n, .008, .003, shade(color, .8), "metal", 12)
    m.cylinder(s.at(tip - handle_dir * .01, handle_v, .01), s.n, .019, .012, RUBBER, "rubber", 14)
    for dv in (-.04, .04):
        rivet_head(m, s, tip - handle_dir * .06, handle_v + dv, .018)


def csc_plate(m: Model, s: Side, u0: float, v0: float) -> None:
    m.plate(s, u0 - .01, v0 - .01, u0 + .19, v0 + .13, .0255, .031, shade(PLATE, .7), "metal", m.pick(.002, 0.))
    m.label_plate(s, u0, v0, u0 + .18, v0 + .1, .024, PLATE, INK, 4, "rivet", 22)
    if m.hero:
        stencil(m, s, "CSC SAFETY APPROVAL", u0 + .008, v0 + .104, .011, .0241, INK)


def door_end(m: Model, s: Side, hd: float, h: float, color: str, frame: str, code: str, kind: str,
             rng: random.Random) -> None:
    bottom, top = .14, h - .21
    m.side_panel(s, -hd + .162, h - .205, hd - .162, h - .006, .004, .15, frame, dents=2)
    m.side_panel(s, -hd + .162, .0125, hd - .162, .135, .004, .15, frame, dents=2)
    if m.hero:
        m.plate(s, -hd + .162, h - .215, hd - .162, h - .203, .006, .06, shade(frame, .9), "paint", .002)
    leaves = []
    for sign in (-1, 1):
        u0, u1 = sorted((sign * .005, sign * (hd - .145)))
        leaves.append(door_leaf(m, s, u0, u1, bottom, top, color, rng))
        for v in (bottom + .22, bottom + .8, top - .8, top - .22):
            door_hinge(m, s, sign * (hd - .145), -sign, v, HARDWARE)
        guides = (bottom + .25, (bottom + top) / 2 + .45, top - .2)
        for offset, handle_v, direction in ((.19, 1.27, sign), (.78, 1.12, -sign)):
            locking_bar(m, s, sign * offset, .06, h - .09, guides, handle_v, direction, HARDWARE)
    m.plate(s, -.008, bottom, .008, top, .026, .07, SEAL, "rubber")
    for sign in (-1, 1):
        a0, a1 = sorted((sign * (hd - .149), sign * (hd - .137)))
        m.plate(s, a0, bottom, a1, top, .026, .07, SEAL, "rubber")
    m.plate(s, -hd + .145, top - .004, hd - .145, top + .007, .026, .07, SEAL, "rubber")
    m.plate(s, -hd + .145, bottom - .007, hd - .145, bottom + .004, .026, .07, SEAL, "rubber")
    csc_plate(m, s, -1.02, 1.15)
    if not m.hero:
        return
    right = leaves[1]
    wall_text(m, right, code, .1, top - .33, .075)
    wall_text(m, right, kind, .1, top - .45, .075)
    for k, line in enumerate(("MAX GROSS 30480 KG", "TARE 2230 KG", "NET 28250 KG", "CU CAP 33.2 CU M")):
        wall_text(m, right, line, .24, top - .63 - k * .05, .032)


def roof(m: Model, s: Side, hw: float, hd: float, color: str, rng: random.Random) -> None:
    a0, a1 = -hw + .1, hw - .15
    profile = corrugation(a0, a1, .23, .008, .026, m.pick(.008, 0.), .32, .32)
    dents = dents_for(rng, a0 + .4, a1 - .4, -hd + .4, hd - .4, 3, (.2, .4), (.004, .01))
    stains = patches(rng, a0 + .2, a1 - .2, -hd + .3, hd - .3, 7)
    wall = Wall(s, False, profile, -hd + .07, hd - .07, dents if m.hero else ())
    corrugated(m, wall, m.seg(10, 1), shade(color, .95), stains=stains if m.hero else ())


def container(m: Model, w: float, d: float, h: float, color: str = OXIDE, code: str = "MNMU 204611 3",
              kind: str = "22G1", pockets: float = 1.025, brand: float = .36, seed: int = 20) -> None:
    hw, hd = w / 2, d / 2
    sides = box_sides(w, d, h)
    frame = shade(color, .84)
    dark = shade(color, .72)
    rng = random.Random(seed)
    m.box((-hw + .1, -hd + .045, .03), (hw - .15, hd - .045, h - .03), CAVITY, "paint")
    for sx in (-1, 1):
        for sy in (-1, 1):
            for top in (False, True):
                casting(m, (sx * (hw - .089), sy * (hd - .081), h - .059 if top else .059), sx, sy, top, dark)
            corner_post(m, sx * hw, sy * hd, .118, h - .118, frame)
    for name in ("front", "back"):
        long_side(m, sides[name], hw, h, color, frame, code, kind, pockets, brand, rng)
    closed_end(m, sides["left"], hd, h, color, frame, code, rng)
    door_end(m, sides["right"], hd, h, color, frame, code, kind, rng)
    roof(m, sides["top"], hw, hd, color, rng)


CONTAINER_STRETCH = ((.98, .98, .98), (1.02, 1.02, 1.12))
SPECS = (
    Spec("container_teal", "obstacle", "yard", (6.058, 2.438, 2.591), container, "container", "iso_container",
         "twenty_teal", stretch=CONTAINER_STRETCH, dirt=.18,
         options=(("color", CONTAINER_TEAL), ("code", "MNMU 248316 8"), ("seed", 37))),
    Spec("container_20ft", "obstacle", "yard", (6.058, 2.438, 2.591), container, "container", "iso_container",
         "twenty_oxide", stretch=CONTAINER_STRETCH, dirt=.3),
    Spec("container_10ft", "obstacle", "yard", (2.991, 2.438, 2.591), container, "container", "iso_container",
         "ten_slate", stretch=CONTAINER_STRETCH, dirt=.3,
         options=(("color", SLATE_BLUE), ("code", "MNMU 100387 5"), ("kind", "12G1"), ("pockets", .6),
                  ("brand", .26), ("seed", 10))),
)
