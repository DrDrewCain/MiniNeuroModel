from __future__ import annotations

import math
from typing import Callable, Dict, List, Optional, Sequence, Tuple

import bmesh
from mathutils import Matrix, Vector

from minimac_kit import Model, Side, Spec, basis, shade

Flat = Tuple[float, float]
Vec3 = Tuple[float, float, float]
Level = Tuple[float, float, float, float]
Look = Tuple[str, str]

FAMILY = "delivery_kit"
PARCEL = (.54, .50, .30)
CARTON_SMALL = (.36, .30, .22)
CARTON_LARGE = (.64, .54, .46)

WHITE = "#e9ece8"
OFF_WHITE = "#f3efe4"
GRAPHITE = "#2b3136"
CHARCOAL = "#3a4248"
IRON = "#2f3438"
STEEL = "#8d979d"
GALV = "#a4aeb4"
STAINLESS = "#b9c2c8"
TYRE = "#1b2329"
DARK = "#101418"
GLASS = "#22384a"
SCREEN = "#1d2a33"
INTERIOR = "#d9dcd6"
SLATE = "#46566a"
KRAFT = "#c49a6c"
CARD = "#b9875a"
CARD_INK = "#6b4a2e"
TAPE = "#c9a46c"
TAG = "#e9e6df"
WARM = "#fff1c2"
COOL = "#e8f4ff"
AMBER = "#ffd9a0"
SIGNAL = "#9be36b"
TAIL = "#b84a36"
FLAG = "#d6e85a"
REFLECT = "#c9cfd2"
COPPER = "#b07a4a"
CREAM = "#ece4d2"
SAND = "#e2d6bd"
MAROON = "#a84a34"
FOREST = "#4a6b52"
SAGE = "#6f8f7a"
STONE = "#d9d4c8"
BRICK = "#8e6e5a"
MORTAR = "#a39e94"
CONCRETE = "#9b9a93"
WOOD = "#8a6a48"
OCHRE = "#b8932e"
PIZZA = "#e8e2d4"
KHAKI = "#7d7458"
CROSS = "#7ddc4a"

LOCKER_W = .72
LOCKER_FRONT, LOCKER_BACK, LOCKER_EAVE = -.29, .33, -.33
LOCKER_PLINTH, LOCKER_FLOOR, LOCKER_CEILING, LOCKER_ROOF, LOCKER_H = .10, .12, 1.92, 2.02, 2.08
LOCKER_SLOTS = ((.12, .66), (.66, 1.04), (1.04, 1.42), (1.42, 1.67), (1.67, 1.92))
LOCKER_OPENING = .33
DOOR_GAP = .004
DOOR_T = .02

ROVER_HALF = (.46, .33)
ROVER_TUB = (.43, .28)
ROVER_SHELL = (.34, .68)
ROVER_BAY_FLOOR = .36
ROVER_WHEEL_R, ROVER_WHEEL_W = .12, .075
ROVER_WHEEL_X = (-.32, 0., .32)
ROVER_WHEEL_Y = .345
ROVER_HINGE = (-.44, .70)
ROVER_LID = (.86, .60)
ROVER_WHIP = (-.475, .20)
DECK = "#3e4a47"
MAT_RUBBER = "#2c3533"
NEST_DECK = "#2a3338"
RAIL_GLASS = "#bcd3dc"
CABINET = "#c9ccc8"
STATUS = ("#eef4f0", "#eef4f1", "#eef4f2", "#eef4f3")

PAD_HALF = 1.5
PAD_DECK = .33
HATCH = .62
HATCH_T = .03
HATCH_GAP = .004
COAMING = .05
HATCH_LEAF_KNUCKLES = ((-.25, -.19), (.19, .25))
HATCH_BODY_KNUCKLES = ((-.29, -.25), (-.19, -.15), (.15, .19), (.25, .29))
MAILBOX_CABINET = (.62, 1.42)
MAILBOX_NECK = 2.64
MAILBOX_RING = 2.92
MAILBOX_DECK = 3.25
MAILBOX_HEAD = .46
MAT = (-1.3, .46, .9)
BIN_CENTRE = .9
BIN_HALF = .36
BIN_TOP = .64
BIN_FLOOR = .13
BALCONY_POSTS = (-.78, -.26, .26, .78)
BALCONY_RAIL = 1.05
BALCONY_FLOOR = 1.1
BALCONY_TRAY = (.45, .4)
DOCK_TOWER = (-.66, -.30)
DOCK_FACE = -.235
DOCK_REACH = .66
DOCK_RAIL_Y = .44
DOCK_TOP = .62
DOCK_CONTACTS = ((-.1, -.05), (.05, .1))
NEST_HALF = (.62, .58)
NEST_RIM = .8
NEST_PLATE = .87
NEST_HINGE = .93
NEST_OPEN = math.radians(105)
NEST_MAST = (-.3, .615)
HOOK_INNER, HOOK_OUTER = .022, .036
BATTERY = (.14, .22, .07)
SWAP = (.55, .35, 2.1)
SWAP_LAND = 2.2
SWAP_DECK = (.65, .55)
SWAP_SLOT = (.24, .13)
SWAP_ROWS = 5
FRAME = "#b0b8bd"
PANEL = "#1c2a3c"
SOLAR_CENTRE = (.55, 2.55)
SOLAR_TILT = math.radians(15)
SOLAR_GRID = (4, 3)
SOLAR_MODULE = (.6, .54)
SOLAR_POST_X = .9
SOLAR_POST_Y = .9
SOLAR_CABINET = (-.45, .45, .25, .75, 1.15)
SOLAR_NEST_Y = -.85
SOLAR_NEST_HALF = .45
SOLAR_LAND = .75
MAST_CABINET = 1.0
MAST_LAND = 4.2
MAST_RADIUS = .45
KERB_FACE = .11
CHARGE_DECK = (-1.85, 2.55, .65)
CHARGE_LAND = .6
CHARGE_BAY = 1.1
CHARGE_BAYS = 4
CHARGE_PLATE = (.5, .55)
CHARGE_CABINET = (-2.55, -1.95)
CHARGE_CABINET_H = 1.3


def cuboid(m: Model, a: Vec3, b: Vec3, color: str, part: str, bevel: float = 0.) -> None:
    lo = (min(a[0], b[0]), min(a[1], b[1]), min(a[2], b[2]))
    hi = (max(a[0], b[0]), max(a[1], b[1]), max(a[2], b[2]))
    m.box(lo, hi, color, part, bevel)


def sheet(m: Model, a: Vec3, b: Vec3, color: str, part: str = "paint", bevel: float = .003, dents: int = 1,
          inward: Optional[Vector] = None) -> None:
    lo = (min(a[0], b[0]), min(a[1], b[1]), min(a[2], b[2]))
    hi = (max(a[0], b[0]), max(a[1], b[1]), max(a[2], b[2]))
    m.panel(lo, hi, color, part, bevel, dents, inward)


def solid(m: Model, a: Vec3, b: Vec3) -> None:
    m.solid((min(a[0], b[0]), min(a[1], b[1]), min(a[2], b[2])), (max(a[0], b[0]), max(a[1], b[1]), max(a[2], b[2])))


def clip_solids(m: Model) -> None:
    if not m.bm.verts:
        return
    lo = [min(v.co[i] for v in m.bm.verts) for i in range(3)]
    hi = [max(v.co[i] for v in m.bm.verts) for i in range(3)]
    kept = []
    for a, b in m.solids:
        a2 = (max(a[0], lo[0]), max(a[1], lo[1]), max(a[2], lo[2]))
        b2 = (min(b[0], hi[0]), min(b[1], hi[1]), min(b[2], hi[2]))
        if all(q > p for p, q in zip(a2, b2)):
            kept.append((a2, b2))
    m.solids = kept


def clipped(build: Callable[..., None]) -> Callable[..., None]:
    def run(m: Model, w: float, d: float, h: float, **options: str | int | float | bool) -> None:
        build(m, w, d, h, **options)
        clip_solids(m)

    return run


def rounded(hx: float, hy: float, r: float, seg: int, cx: float = 0., cy: float = 0.) -> List[Flat]:
    radius = max(1e-4, min(r, hx - 1e-4, hy - 1e-4))
    corners = ((hx - radius, hy - radius, 0.), (-hx + radius, hy - radius, .5 * math.pi),
               (-hx + radius, -hy + radius, math.pi), (hx - radius, -hy + radius, 1.5 * math.pi))
    points: List[Flat] = []
    for x, y, start in corners:
        for k in range(seg + 1):
            a = start + .5 * math.pi * k / seg
            points.append((cx + x + radius * math.cos(a), cy + y + radius * math.sin(a)))
    return points


def ring_verts(piece: bmesh.types.BMesh, level: Level, seg: int, cx: float, cy: float) -> list:
    z, hx, hy, r = level
    return [piece.verts.new((x, y, z)) for x, y in rounded(hx, hy, r, seg, cx, cy)]


def bridge(piece: bmesh.types.BMesh, low: list, high: list) -> list:
    faces = []
    for k in range(len(low)):
        j = (k + 1) % len(low)
        faces.append(piece.faces.new((low[k], low[j], high[j], high[k])))
    return faces


def loft(m: Model, levels: Sequence[Level], seg: int, color: str, part: str, cx: float = 0., cy: float = 0.,
         alt: Optional[Dict[int, Look]] = None) -> None:
    piece = bmesh.new()
    rings = [ring_verts(piece, level, seg, cx, cy) for level in levels]
    looks: dict = {}
    worn = []
    for index, (low, high) in enumerate(zip(rings, rings[1:])):
        band = bridge(piece, low, high)
        if index > 0 and index < len(rings) - 2:
            worn.extend(band)
        if alt is not None and index in alt:
            looks.update({face: alt[index] for face in band})
    piece.faces.new(rings[0])
    top = piece.faces.new(rings[-1])
    if alt is not None and -1 in alt:
        looks[top] = alt[-1]
    m.merge(piece, color, part, worn, looks)


def tub(m: Model, levels: Sequence[Level], hole: Tuple[float, float, float], floor: float, seg: int, color: str,
        part: str, inside: Look, cx: float = 0., cy: float = 0.) -> None:
    piece = bmesh.new()
    rings = [ring_verts(piece, level, seg, cx, cy) for level in levels]
    top = levels[-1][0]
    rim = ring_verts(piece, (top, hole[0], hole[1], hole[2]), seg, cx, cy)
    base = ring_verts(piece, (floor, hole[0], hole[1], hole[2]), seg, cx, cy)
    worn = []
    for index, (low, high) in enumerate(zip(rings, rings[1:])):
        band = bridge(piece, low, high)
        if index > 0:
            worn.extend(band)
    worn.extend(bridge(piece, rings[-1], rim))
    looks = {face: inside for face in bridge(piece, rim, base)}
    looks[piece.faces.new(base)] = inside
    piece.faces.new(rings[0])
    m.merge(piece, color, part, worn, looks)


def bar(m: Model, a: Vec3, b: Vec3, width: float, thick: float, normal: Vec3, color: str, part: str) -> None:
    va, vb = Vector(a), Vector(b)
    matrix = Matrix.Translation((va + vb) / 2) @ basis(vb - va, Vector(normal))
    m.block(((vb - va).length, width, thick), matrix, color, part, m.pick(.002, 0.))


def lens(m: Model, centre: Vec3, normal: Vec3, radius: float, color: str = GLASS) -> None:
    out = Vector(normal)
    m.cylinder(Vector(centre), out, radius * 1.35, .006, DARK, "plastic", m.seg(16, 8))
    m.cylinder(Vector(centre) + out * .004, out, radius, .004, color, "glass", m.seg(16, 8))


FACES = {"-y": ((1., 0., 0.), (0., 0., 1.), (0., -1., 0.)), "+y": ((-1., 0., 0.), (0., 0., 1.), (0., 1., 0.)),
         "+x": ((0., 1., 0.), (0., 0., 1.), (1., 0., 0.)), "-x": ((0., -1., 0.), (0., 0., 1.), (-1., 0., 0.)),
         "+z": ((1., 0., 0.), (0., 1., 0.), (0., 0., 1.))}


def face(origin: Vec3, facing: str) -> Side:
    u, v, n = FACES[facing]
    return Side(Vector(origin), Vector(u), Vector(v), Vector(n), 1.)


def disc(u: float, v: float, r: float, count: int, start: float = 0., sweep: float = math.tau) -> List[Flat]:
    closed = abs(sweep - math.tau) < 1e-9
    steps = count if closed else count + 1
    return [(u + r * math.cos(start + sweep * k / count), v + r * math.sin(start + sweep * k / count)) for k in range(steps)]


def rect(u0: float, v0: float, u1: float, v1: float) -> List[Flat]:
    return [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]


def paint(m: Model, side: Side, points: Sequence[Flat], color: str, part: str = "paint", t: float = .0015) -> None:
    m.face_prism(side, list(points), -t, .0002, color, part)


def icon_parcel(m: Model, side: Side, u: float, v: float, s: float, color: str, ink: str) -> None:
    paint(m, side, rect(u - s / 2, v - s / 2, u + s / 2, v + s * .32), color)
    paint(m, side, [(u - s / 2, v + s * .34), (u + s / 2, v + s * .34), (u + s * .42, v + s / 2), (u - s * .42, v + s / 2)],
          color)
    paint(m, side, rect(u - s * .07, v - s / 2, u + s * .07, v + s / 2), ink, t=.0025)


def icon_cross(m: Model, side: Side, u: float, v: float, s: float, color: str, part: str = "paint",
               t: float = .0015) -> None:
    paint(m, side, rect(u - s / 2, v - s / 6, u + s / 2, v + s / 6), color, part, t)
    paint(m, side, rect(u - s / 6, v - s / 2, u - s / 6 + s / 3, v - s / 6), color, part, t)
    paint(m, side, rect(u - s / 6, v + s / 6, u - s / 6 + s / 3, v + s / 2), color, part, t)


def icon_arrow(m: Model, side: Side, u: float, v: float, s: float, color: str, down: bool = True) -> None:
    k = -1. if down else 1.
    tip, neck = v + k * s / 2, v + k * s * .02
    paint(m, side, [(u - s * .14, v - k * s / 2), (u + s * .14, v - k * s / 2), (u + s * .14, neck), (u + s * .36, neck),
                    (u, tip), (u - s * .36, neck), (u - s * .14, neck)], color)


def icon_drone(m: Model, side: Side, u: float, v: float, s: float, color: str, ink: str) -> None:
    arm = s * .07
    for a in (math.pi / 4, 3 * math.pi / 4):
        c, d = math.cos(a) * s * .36, math.sin(a) * s * .36
        nx, ny = -math.sin(a) * arm, math.cos(a) * arm
        paint(m, side, [(u - c - nx, v - d - ny), (u + c - nx, v + d - ny), (u + c + nx, v + d + ny),
                        (u - c + nx, v - d + ny)], color)
    for a in (math.pi / 4, 3 * math.pi / 4, 5 * math.pi / 4, 7 * math.pi / 4):
        cu, cv = u + math.cos(a) * s * .36, v + math.sin(a) * s * .36
        paint(m, side, disc(cu, cv, s * .15, 12), color)
        paint(m, side, disc(cu, cv, s * .05, 8), ink, t=.0025)
    paint(m, side, rect(u - s * .13, v - s * .13, u + s * .13, v + s * .13), color, t=.0025)


def icon_bag(m: Model, side: Side, u: float, v: float, s: float, color: str) -> None:
    paint(m, side, [(u - s * .36, v - s / 2), (u + s * .36, v - s / 2), (u + s * .3, v + s * .18), (u - s * .3, v + s * .18)],
          color)
    for a0 in range(6):
        a, b = math.pi * a0 / 6, math.pi * (a0 + 1) / 6
        r0, r1 = s * .15, s * .21
        paint(m, side, [(u + r0 * math.cos(a), v + s * .18 + r0 * math.sin(a)),
                        (u + r1 * math.cos(a), v + s * .18 + r1 * math.sin(a)),
                        (u + r1 * math.cos(b), v + s * .18 + r1 * math.sin(b)),
                        (u + r0 * math.cos(b), v + s * .18 + r0 * math.sin(b))], color)


def icon_bowl(m: Model, side: Side, u: float, v: float, s: float, color: str) -> None:
    paint(m, side, disc(u, v - s * .05, s * .42, 12, math.pi, math.pi), color)
    paint(m, side, rect(u - s * .5, v - s * .05, u + s * .5, v + s * .02), color)
    for du in (-.18, 0., .18):
        paint(m, side, [(u + s * du - s * .035, v + s * .12), (u + s * du + s * .035, v + s * .12),
                        (u + s * du + s * .08, v + s * .45), (u + s * du + s * .01, v + s * .45)], color)


def icon_rover(m: Model, side: Side, u: float, v: float, s: float, color: str, ink: str) -> None:
    paint(m, side, rounded(s * .42, s * .2, s * .08, 3, u, v + s * .05), color)
    for du in (-.3, 0., .3):
        paint(m, side, disc(u + s * du, v - s * .24, s * .11, 10), color)
        paint(m, side, disc(u + s * du, v - s * .24, s * .04, 6), ink, t=.0025)
    paint(m, side, rect(u - s * .34, v + s * .25, u - s * .31, v + s * .5), color)


def icon_basket(m: Model, side: Side, u: float, v: float, s: float, color: str, ink: str) -> None:
    paint(m, side, [(u - s * .45, v), (u + s * .45, v), (u + s * .34, v - s * .42), (u - s * .34, v - s * .42)], color)
    for du in (-.2, 0., .2):
        paint(m, side, rect(u + s * du - s * .025, v - s * .36, u + s * du + s * .025, v - s * .06), ink, t=.0025)
    for a0 in range(6):
        a, b = math.pi * a0 / 6, math.pi * (a0 + 1) / 6
        r0, r1 = s * .27, s * .33
        paint(m, side, [(u + r0 * math.cos(a), v + r0 * math.sin(a)), (u + r1 * math.cos(a), v + r1 * math.sin(a)),
                        (u + r1 * math.cos(b), v + r1 * math.sin(b)), (u + r0 * math.cos(b), v + r0 * math.sin(b))], color)


def lamp(m: Model, centre: Vec3, radius: float, color: str, base: str = CHARCOAL) -> None:
    x, y, z = centre
    m.cylinder((x, y, z + radius * .2), "Z", radius * 1.3, radius * .4, base, "plastic", m.seg(16, 8))
    m.sphere((x, y, z + radius * .4), radius, color, "glow", m.seg(16, 8), squash=.7)


def bricks(m: Model, x0: float, x1: float, z0: float, z1: float, y: float, holes: Sequence[Tuple[float, float, float, float]],
           color: str = BRICK) -> None:
    if not m.hero:
        return
    course, length, joint = .075, .215, .01
    rows = int((z1 - z0) / course)
    for row in range(rows):
        zb, zt = z0 + row * course + joint / 2, z0 + (row + 1) * course - joint / 2
        offset = 0. if row % 2 == 0 else (length + joint) / 2
        x = x0 - offset
        while x < x1:
            a, b = max(x + joint / 2, x0), min(x + length + joint / 2, x1)
            for lo, hi in brick_spans(a, b, zb, zt, holes):
                if hi - lo > .02:
                    m.box((lo, y - .006, zb), (hi, y + .002, zt), color, "masonry", .003)
            x += length + joint


def brick_spans(a: float, b: float, zb: float, zt: float,
                holes: Sequence[Tuple[float, float, float, float]]) -> List[Tuple[float, float]]:
    spans = [(a, b)]
    for hx0, hx1, hz0, hz1 in holes:
        if zt <= hz0 or zb >= hz1:
            continue
        cut = []
        for lo, hi in spans:
            if hi <= hx0 or lo >= hx1:
                cut.append((lo, hi))
                continue
            if lo < hx0:
                cut.append((lo, hx0))
            if hi > hx1:
                cut.append((hx1, hi))
        spans = cut
    return spans


def wall_with_holes(m: Model, x0: float, x1: float, z0: float, z1: float, y0: float, y1: float,
                    holes: Sequence[Tuple[float, float, float, float]], color: str, part: str) -> None:
    cuts = sorted({x0, x1, *[h[0] for h in holes], *[h[1] for h in holes]})
    for a, b in zip(cuts, cuts[1:]):
        mid = (a + b) / 2
        spans = [(z0, z1)]
        for hx0, hx1, hz0, hz1 in holes:
            if not hx0 <= mid <= hx1:
                continue
            spans = [piece for lo, hi in spans for piece in ((lo, min(hi, hz0)), (max(lo, hz1), hi)) if piece[1] - piece[0] > 1e-6]
        for lo, hi in spans:
            cuboid(m, (a, y0, lo), (b, y1, hi), color, part)


def corrugated(m: Model, x0: float, x1: float, z0: float, z1: float, y: float, facing: float, color: str,
               pitch: float = .14, depth: float = .03) -> None:
    if not m.hero:
        cuboid(m, (x0, y, z0), (x1, y + facing * depth, z1), color, "paint")
        return
    count = max(1, round((x1 - x0) / pitch))
    step = (x1 - x0) / count
    outline: List[Flat] = []
    for k in range(count):
        a = x0 + k * step
        outline += [(a, y), (a + step * .12, y + facing * depth), (a + step * .5, y + facing * depth),
                     (a + step * .62, y)]
    outline += [(x1, y), (x1, y - facing * .004), (x0, y - facing * .004)]
    m.prism(outline, z0, z1, color, "paint")


def louvre(m: Model, side: Side, u0: float, v0: float, u1: float, v1: float, count: int, frame: str = CHARCOAL) -> None:
    if m.far:
        return
    m.louvres(side, u0, v0, u1, v1, -.012, count, frame, shade(frame, 1.25))


def stencil_ring(m: Model, centre: Flat, r0: float, r1: float, z: float, color: str) -> None:
    m.ring(r0, r1, z, z + .002, color, "paint", m.seg(72, 32), centre)


def rover_level(z: float, inset: float) -> Level:
    return z, ROVER_HALF[0] - inset, ROVER_HALF[1] - inset, .12 - inset


def rover_shell(m: Model) -> None:
    low, top = ROVER_SHELL
    profile = [(low, 0.), (top - .05, 0.), (top - .025, .006), (top - .01, .018), (top, .03)]
    if not m.hero:
        profile = [(low, 0.), (top - .03, 0.), (top, .03)]
    levels = [rover_level(z, inset) for z, inset in profile]
    tub(m, levels, (ROVER_HALF[0] - .06, ROVER_HALF[1] - .06, .06), ROVER_BAY_FLOOR, m.seg(10, 4), WHITE, "plastic",
        (CHARCOAL, "plastic"))
    m.box((-.39, -.26, ROVER_BAY_FLOOR), (.39, .26, ROVER_BAY_FLOOR + .006), TYRE, "rubber")
    for k in range(13 if m.hero else 0):
        x = -.36 + k * .06
        m.box((x - .008, -.25, ROVER_BAY_FLOOR + .006), (x + .008, .25, ROVER_BAY_FLOOR + .01), shade(TYRE, 1.25),
              "rubber")


def rover_tub(m: Model) -> None:
    hx, hy = ROVER_TUB
    seg = m.seg(10, 4)
    loft(m, [(.10, hx - .02, hy - .02, .08), (.12, hx, hy, .1), (ROVER_SHELL[0] + .01, hx, hy, .1)], seg, GRAPHITE,
         "plastic")
    loft(m, [(.135, hx + .012, hy + .012, .11), (.175, hx + .012, hy + .012, .11)], seg, TYRE, "rubber")
    for side in (-1., 1.):
        m.box((-hx + .02, side * hy - .004, .2), (hx - .06, side * hy + .004, .3), CHARCOAL, "plastic",
              m.pick(.002, 0.))


def rover_wheel(m: Model, x: float, side: float) -> None:
    r, w = ROVER_WHEEL_R, ROVER_WHEEL_W
    y = side * ROVER_WHEEL_Y
    m.cylinder((x, y, r), "Y", m.pick(r - .008, r), w, TYRE, "rubber", m.seg(40, 16), bevel=m.pick(.01, 0.))
    if m.far:
        return
    m.cylinder((x, y + side * (w / 2 - .004), r), "Y", .072, .012, CHARCOAL, "plastic", m.seg(32, 12))
    m.cylinder((x, y + side * (w / 2 + .002), r), "Y", .03, .008, STAINLESS, "metal", m.seg(20, 8))
    m.cylinder((x, y - side * (w / 2 + .012), r), "Y", .05, .025, GRAPHITE, "metal", m.seg(24, 10))
    if not m.hero:
        return
    lugs = 36
    for k in range(lugs):
        a = math.tau * k / lugs
        for half in (-1., 1.):
            frame = Matrix.Translation((x + (r - .006) * math.cos(a), y + half * .017, r + (r - .006) * math.sin(a)))
            tilt = Matrix.Rotation(half * .45, 4, "X")
            m.block((.012, .03, .014), frame @ Matrix.Rotation(-a, 4, "Y") @ tilt, shade(TYRE, 1.12), "rubber",
                    .002)
    for k in range(5):
        a = math.tau * k / 5
        point = Vector((x + .05 * math.cos(a), y + side * (w / 2 + .002), r + .05 * math.sin(a)))
        m.bolt(point, Vector((0., side, 0.)), STEEL, .8)


def rover_bogie(m: Model, side: float) -> None:
    y = side * (ROVER_TUB[1] + .014)
    pivot, knee = (-.06, y, .27), (.16, y, .2)
    rear, middle, front = ((x, y, ROVER_WHEEL_R) for x in ROVER_WHEEL_X)
    for a, b in ((pivot, rear), (pivot, knee), (knee, middle), (knee, front)):
        bar(m, a, b, .03, .016, (0., 1., 0.), CHARCOAL, "metal")
    for p, radius in ((pivot, .03), (knee, .024), (rear, .02), (middle, .02), (front, .02)):
        m.cylinder(p, "Y", radius, .03, STEEL, "metal", m.seg(16, 8))


def rover_lights(m: Model) -> None:
    hx = ROVER_HALF[0]
    m.box((hx - .006, -.17, .45), (hx + .006, .17, .58), GLASS, "glass", m.pick(.004, 0.))
    for y in (-.1, 0., .1):
        lens(m, (hx + .006, y, .515), (1., 0., 0.), .018)
    for side in (-1., 1.):
        cuboid(m, (hx - .006, side * .08, .40), (hx + .008, side * .17, .43), WARM, "glow", m.pick(.003, 0.))
        cuboid(m, (-hx - .008, side * .08, .40), (-hx + .006, side * .17, .43), TAIL, "glow", m.pick(.003, 0.))
        cuboid(m, (-.3, side * (ROVER_HALF[1] + .001), .36), (.3, side * (ROVER_HALF[1] + .005), .37), COOL, "glow")
        cuboid(m, (-ROVER_TUB[0] - .006, side * .05, .17), (-ROVER_TUB[0] + .004, side * .1, .21), COPPER, "metal")
    lens(m, (-hx - .006, 0., .5), (-1., 0., 0.), .014)
    for y in (-.18, -.06, .06, .18):
        m.cylinder((ROVER_TUB[0] + .002, y, .24), "X", .012, .01, DARK, "plastic", m.seg(12, 6))


def rover_whip(m: Model) -> None:
    x, y = ROVER_WHIP
    m.box((x - .015, y - .025, .56), (-ROVER_HALF[0] + .004, y + .025, .62), CHARCOAL, "plastic", m.pick(.003, 0.))
    m.cylinder((x, y, .655), "Z", .011, .07, GRAPHITE, "metal", m.seg(12, 6))
    for k in range(6 if m.hero else 0):
        m.ring(.0095, .0125, .628 + k * .01, .633 + k * .01, STEEL, "metal", 10, (x, y))
    m.cylinder((x, y, 1.15), "Z", .0045, .9, GRAPHITE, "metal", m.seg(8, 6))
    m.prism([(x, 1.58), (x, 1.44), (x - .15, 1.53)], y - .0015, y + .0015, FLAG, "fabric", axis="Y")
    m.prism([(x - .02, 1.555), (x - .02, 1.535), (x - .1, 1.537)], y - .0022, y + .0022, REFLECT, "fabric",
            axis="Y")
    m.sphere((x, y, 1.605), .011, AMBER, "glow", m.seg(12, 8))


def rover_hinge(m: Model) -> None:
    hx, hz = ROVER_HINGE
    for y0, y1 in ((-.2, -.16), (.16, .2)):
        m.box((-ROVER_HALF[0] - .004, y0, hz - .045), (hx + .006, y1, hz - .004), CHARCOAL, "metal")
        m.cylinder((hx, (y0 + y1) / 2, hz), "Y", .011, y1 - y0, STEEL, "metal", m.seg(16, 8))


def rover(m: Model, w: float, d: float, h: float) -> None:
    rover_tub(m)
    rover_shell(m)
    for x in ROVER_WHEEL_X:
        for side in (-1., 1.):
            rover_wheel(m, x, side)
    if not m.far:
        for side in (-1., 1.):
            rover_bogie(m, side)
        rover_hinge(m)
    rover_lights(m)
    rover_whip(m)
    if m.hero:
        rover_fixings(m)
    solid(m, (-ROVER_HALF[0] - .01, -ROVER_HALF[1], .1), (ROVER_HALF[0] + .01, ROVER_HALF[1], ROVER_SHELL[1] + .03))
    solid(m, (-.45, -ROVER_WHEEL_Y - ROVER_WHEEL_W / 2, 0.), (.45, ROVER_WHEEL_Y + ROVER_WHEEL_W / 2, .25))
    solid(m, (-.63, ROVER_WHIP[1] - .03, .56), (-ROVER_HALF[0], ROVER_WHIP[1] + .03, 1.62))


def rover_fixings(m: Model) -> None:
    hx, hy = ROVER_TUB
    for k in range(9):
        x = -hx + .07 + k * (2 * hx - .14) / 8
        for side in (-1., 1.):
            m.screw(Vector((x, side * hy, .29)), Vector((0., side, 0.)))
    for k in range(10):
        y = -.2 + k * .044
        m.box((ROVER_HALF[0] - .004, y - .008, .6), (ROVER_HALF[0] + .003, y + .008, .63), DARK, "plastic")
    bay_x, bay_y = ROVER_HALF[0] - .045, ROVER_HALF[1] - .045
    for k in range(28):
        a = math.tau * (k + .5) / 28
        c, s = math.cos(a), math.sin(a)
        scale = 1 / max(abs(c) / bay_x, abs(s) / bay_y)
        m.screw(Vector((c * scale, s * scale, ROVER_SHELL[1])), Vector((0., 0., 1.)))


def rover_lid(m: Model, w: float, d: float, h: float) -> None:
    lx, ly = ROVER_LID
    cx = .44
    base = ROVER_SHELL[1] - ROVER_HINGE[1]
    seg = m.seg(12, 4)
    profile = [(base, 0.), (base + .03, 0.), (base + .04, .008), (base + .046, .02), (base + .05, .04)]
    if not m.hero:
        profile = [(base, 0.), (base + .035, 0.), (base + .05, .03)]
    loft(m, [(z, lx / 2 - inset, ly / 2 - inset, .09 - inset) for z, inset in profile], seg, WHITE, "plastic", cx)
    loft(m, [(base - .006, lx / 2 - .035, ly / 2 - .035, .06), (base, lx / 2 - .035, ly / 2 - .035, .06)], seg, TYRE,
         "rubber", cx)
    m.box((cx + lx / 2 - .05, -.06, base - .02), (cx + lx / 2 - .035, .06, base), STEEL, "metal")
    m.box((cx + lx / 2 - .004, -.09, base + .012), (cx + lx / 2 + .004, .09, base + .028), CHARCOAL, "plastic",
          m.pick(.002, 0.))
    for y0, y1 in ((-.24, -.2), (-.16, -.12), (.12, .16), (.2, .24)):
        m.cylinder((0., (y0 + y1) / 2, 0.), "Y", .011, y1 - y0, STEEL, "metal", m.seg(16, 8))
        m.box((.004, y0, base + .006), (.07, y1, base + .02), CHARCOAL, "metal")
        m.box((.004, y0, -.008), (.016, y1, base + .02), CHARCOAL, "metal")
    if m.hero:
        for k in range(16):
            a = math.tau * k / 16
            m.screw(Vector((cx + (lx / 2 - .05) * math.cos(a), (ly / 2 - .05) * math.sin(a), base - .006)),
                    Vector((0., 0., -1.)))


def locker_shell(m: Model) -> None:
    half = LOCKER_W / 2
    m.box((-half + .01, LOCKER_FRONT + .02, 0.), (half - .01, LOCKER_BACK - .02, LOCKER_PLINTH), IRON, "paint")
    cuboid(m, (-half, LOCKER_FRONT, LOCKER_PLINTH), (half, LOCKER_BACK, LOCKER_FLOOR), GALV, "galvanised")
    for side in (-1., 1.):
        sheet(m, (side * half, LOCKER_FRONT + .02, LOCKER_PLINTH), (side * (half - .02), LOCKER_BACK, LOCKER_ROOF),
              GRAPHITE, dents=2)
    sheet(m, (-half + .02, LOCKER_BACK - .02, LOCKER_FLOOR), (half - .02, LOCKER_BACK, LOCKER_ROOF), GRAPHITE, dents=2)


def locker_crown(m: Model) -> None:
    half = LOCKER_W / 2
    cuboid(m, (-half, LOCKER_FRONT - .01, LOCKER_CEILING + .02), (half, LOCKER_FRONT + .02, LOCKER_ROOF), GRAPHITE,
           "paint", m.pick(.003, 0.))
    m.box((-half + .06, LOCKER_FRONT - .013, LOCKER_CEILING + .045), (half - .06, LOCKER_FRONT - .01, LOCKER_CEILING + .055),
          COOL, "glow")
    cuboid(m, (-half, LOCKER_EAVE, LOCKER_ROOF), (half, LOCKER_BACK, LOCKER_H), CHARCOAL, "paint", m.pick(.008, 0.))
    cuboid(m, (-half, LOCKER_EAVE - .004, LOCKER_ROOF - .025), (half, LOCKER_EAVE + .012, LOCKER_ROOF), CHARCOAL,
           "paint")


def locker_frame(m: Model) -> None:
    half = LOCKER_W / 2
    locker_shell(m)
    for side in (-1., 1.):
        sheet(m, (side * (half - .02), LOCKER_FRONT + .02, LOCKER_FLOOR),
              (side * (half - .025), LOCKER_BACK - .02, LOCKER_CEILING), INTERIOR, dents=0)
        sheet(m, (side * half, LOCKER_FRONT, LOCKER_PLINTH), (side * LOCKER_OPENING, LOCKER_FRONT + .02, LOCKER_CEILING + .02),
              GRAPHITE, dents=0)
    sheet(m, (-half + .025, LOCKER_BACK - .025, LOCKER_FLOOR), (half - .025, LOCKER_BACK - .02, LOCKER_CEILING),
          INTERIOR, dents=0)
    sheet(m, (-LOCKER_OPENING, LOCKER_FRONT, LOCKER_CEILING), (LOCKER_OPENING, LOCKER_BACK - .02, LOCKER_CEILING + .02),
          GALV, "galvanised", dents=0)
    locker_crown(m)


def locker_shelf(m: Model, z: float) -> None:
    sheet(m, (-LOCKER_OPENING - .005, LOCKER_FRONT + .02, z - .006), (LOCKER_OPENING + .005, LOCKER_BACK - .025, z + .006),
          INTERIOR, dents=0)
    cuboid(m, (-LOCKER_OPENING, LOCKER_FRONT, z - .01), (LOCKER_OPENING, LOCKER_FRONT + .02, z + .01), GRAPHITE, "paint",
           m.pick(.002, 0.))


def locker_slot(m: Model, z0: float, z1: float) -> None:
    led = z1 - .05
    m.box((LOCKER_OPENING + .007, LOCKER_FRONT - .003, led - .007), (LOCKER_OPENING + .021, LOCKER_FRONT, led + .007),
          SIGNAL, "glow")
    mid = (z0 + z1) / 2
    m.box((LOCKER_OPENING - .006, LOCKER_FRONT + .02, mid - .03), (LOCKER_OPENING, LOCKER_FRONT + .04, mid + .03), STEEL,
          "metal")
    for zk in door_knuckles(z1 - z0):
        z = z0 + .01 + DOOR_GAP + zk
        m.cylinder((-LOCKER_OPENING, LOCKER_FRONT, z - .016), "Z", .006, .03, STAINLESS, "metal", m.seg(12, 6))
        m.box((-LOCKER_OPENING - .026, LOCKER_FRONT - .003, z - .03), (-LOCKER_OPENING - .004, LOCKER_FRONT, z - .002),
              STAINLESS, "metal")
    if not m.hero:
        return
    for k in range(6):
        x = -.2 + k * .08
        m.box((x - .025, LOCKER_BACK - .0265, z1 - .07), (x + .025, LOCKER_BACK - .025, z1 - .062), CHARCOAL, "paint")
    m.cylinder((0., LOCKER_FRONT + .1, z1 - .009), "Z", .008, .006, DARK, "glass", 12)


def door_knuckles(slot: float) -> Tuple[float, float]:
    height = slot - .02 - 2 * DOOR_GAP
    return .05, height - .05


def locker_fixings(m: Model) -> None:
    half = LOCKER_W / 2
    for k in range(10):
        z = LOCKER_FLOOR + .08 + k * .19
        for side in (-1., 1.):
            m.screw(Vector((side * (half - .015), LOCKER_FRONT, z)), Vector((0., -1., 0.)))
            for y in (LOCKER_FRONT + .06, LOCKER_BACK - .06):
                m.rivet(Vector((side * half, y, z)), Vector((side, 0., 0.)))


def locker_column(m: Model, w: float, d: float, h: float) -> None:
    locker_frame(m)
    for z0, z1 in LOCKER_SLOTS:
        locker_shelf(m, z0)
        if not m.far:
            locker_slot(m, z0, z1)
    locker_shelf(m, LOCKER_CEILING)
    if m.hero:
        locker_fixings(m)
    solid(m, (-LOCKER_W / 2, LOCKER_EAVE, 0.), (LOCKER_W / 2, LOCKER_BACK, LOCKER_H))


def locker_door(m: Model, w: float, d: float, h: float) -> None:
    x0, x1 = DOOR_GAP, DOOR_GAP + w
    sheet(m, (x0, 0., 0.), (x1, DOOR_T, h), INTERIOR, dents=1, inward=Vector((0., 1., 0.)))
    zc = h / 2
    cuboid(m, (x1 - .014, -.013, zc - .055), (x1 - .002, 0., zc + .055), STAINLESS, "metal", m.pick(.002, 0.))
    for zk in door_knuckles(h + .02 + 2 * DOOR_GAP):
        m.cylinder((0., 0., zk + .02), "Z", .006, .04, STAINLESS, "metal", m.seg(12, 6))
    if m.far:
        return
    cuboid(m, (x0 + .04, -.002, .04), (x1 - .04, 0., h - .04), shade(INTERIOR, 1.03), "paint", m.pick(.0015, 0.))
    cuboid(m, (x1 - .095, -.007, zc - .036), (x1 - .049, 0., zc + .036), DARK, "plastic", m.pick(.003, 0.))
    m.box((x1 - .077, -.0085, zc + .018), (x1 - .067, -.007, zc + .027), SIGNAL, "glow")
    m.box((x1 - .087, -.0082, zc - .022), (x1 - .057, -.007, zc + .006), GLASS, "glass")
    for zk in door_knuckles(h + .02 + 2 * DOOR_GAP):
        m.box((0., -.003, zk + .002), (.032, 0., zk + .038), STAINLESS, "metal")
    if not m.hero:
        return
    sheet(m, (x0 + .02, DOOR_T, .02), (x1 - .02, DOOR_T + .006, h - .02), shade(INTERIOR, .9), dents=0)
    for a, b in (((x0 + .008, DOOR_T, .008), (x1 - .008, DOOR_T + .004, .014)),
                 ((x0 + .008, DOOR_T, h - .014), (x1 - .008, DOOR_T + .004, h - .008)),
                 ((x0 + .008, DOOR_T, .014), (x0 + .014, DOOR_T + .004, h - .014)),
                 ((x1 - .014, DOOR_T, .014), (x1 - .008, DOOR_T + .004, h - .014))):
        m.box(a, b, TYRE, "rubber")
    if h > .4:
        for row in range(2):
            for k in range(7):
                x = x0 + .13 + k * .055
                m.box((x - .018, -.003, .07 + row * .025), (x + .018, 0., .078 + row * .025), DARK, "paint")
    for zk in door_knuckles(h + .02 + 2 * DOOR_GAP):
        for z in (zk + .009, zk + .031):
            m.screw(Vector((.022, -.003, z)), Vector((0., -1., 0.)))


def carton_body(m: Model, w: float, d: float, h: float, band: float) -> None:
    if not m.hero:
        m.box((-w / 2, -d / 2, 0.), (w / 2, d / 2, h), CARD, "cardboard", .005)
        return
    piece = bmesh.new()
    bmesh.ops.create_cube(piece, size=1.)
    bmesh.ops.scale(piece, vec=(w, d, h), verts=list(piece.verts))
    bmesh.ops.translate(piece, vec=(0., 0., h / 2), verts=list(piece.verts))
    for axis, size in enumerate((w, d, h)):
        along = [e for e in piece.edges if abs(e.verts[0].co[axis] - e.verts[1].co[axis]) > 1e-7]
        bmesh.ops.subdivide_edges(piece, edges=along, cuts=min(40, int(size / .02)), use_grid_fill=True)
    piece.normal_update()
    sharp = [e for e in piece.edges if len(e.link_faces) == 2 and e.link_faces[0].normal.dot(e.link_faces[1].normal) < .5]
    edges = list(bmesh.ops.bevel(piece, geom=sharp, offset=.005, offset_type="OFFSET", segments=2, profile=.5,
                                 affect="EDGES", clamp_overlap=True)["faces"])
    dents = [(m.rng.choice((-1., 1.)), m.rng.uniform(.25, .75), m.rng.uniform(.25, .7)) for _ in range(3)]
    for v in piece.verts:
        for side, u, t in dents:
            if abs(v.co.y - side * d / 2) > 1e-4 or abs(v.co.x) < band / 2 + .04:
                continue
            dist = math.hypot(v.co.x - (u - .5) * w, v.co.z - t * h)
            if dist < .05:
                v.co.y -= side * .004 * (1 - (dist / .05) ** 2) ** 2
    m.merge(piece, CARD, "cardboard", edges)


def carton(m: Model, w: float, d: float, h: float) -> None:
    band = .08
    carton_body(m, w, d, h, band)
    for y0, y1 in ((-d / 2 - .0008, -d / 2), (d / 2, d / 2 + .0008)):
        m.box((-band / 2, y0, 0.), (band / 2, y1, h + .0008), TAG, "label")
    m.box((-band / 2, -d / 2, h), (band / 2, d / 2, h + .0008), TAG, "label")
    m.box((-w / 2, -.024, h), (w / 2, .024, h + .0005), TAPE, "plastic")
    for sign in (-1., 1.):
        x0, x1 = sorted((sign * w / 2, sign * (w / 2 + .0005)))
        m.box((x0, -.024, h - .07), (x1, .024, h), TAPE, "plastic")
    if not m.hero:
        return
    for sign in (-1., 1.):
        x0, x1 = sorted((sign * w / 2, sign * (w / 2 + .0004)))
        for y in (-d / 4, d / 4):
            for dz in (0., .06):
                stem = h * .5 + dz
                m.box((x0, y - .006, stem - .03), (x1, y + .006, stem), CARD_INK, "cardboard")
                m.prism([(y - .016, stem), (y + .016, stem), (y, stem + .022)], x0, x1, CARD_INK, "cardboard",
                        axis="X")
        if w > .6:
            m.box((x0, -.06, h - .14), (x1, .06, h - .1), shade(CARD, .45), "cardboard", .006)


def locker_screen(m: Model) -> None:
    front = LOCKER_FRONT - .0135
    cuboid(m, (-.19, LOCKER_FRONT - .012, 1.16), (.19, LOCKER_FRONT, 1.64), DARK, "plastic", m.pick(.006, 0.))
    m.box((-.17, front, 1.19), (.17, LOCKER_FRONT - .012, 1.61), SCREEN, "glass")
    if m.far:
        return
    glass = face((0., front, 0.), "-y")
    icon_parcel(m, glass, 0., 1.46, .12, COOL, SCREEN)
    for k in range(3):
        paint(m, glass, rect(-.12, 1.25 + k * .035, .12 - k * .05, 1.265 + k * .035), SIGNAL if k == 0 else COOL, "glow",
              .0008)


def locker_keypad(m: Model) -> None:
    cuboid(m, (.04, LOCKER_FRONT - .012, .9), (.19, LOCKER_FRONT, 1.1), CHARCOAL, "plastic", m.pick(.004, 0.))
    if not m.hero:
        m.box((.055, LOCKER_FRONT - .016, .915), (.175, LOCKER_FRONT - .012, 1.085), STAINLESS, "metal")
        return
    for row in range(4):
        for col in range(3):
            x, z = .07 + col * .045, .93 + row * .045
            cuboid(m, (x - .017, LOCKER_FRONT - .02, z - .016), (x + .017, LOCKER_FRONT - .012, z + .016), STAINLESS,
                   "metal", .002)


def locker_scanner(m: Model) -> None:
    cuboid(m, (-.19, LOCKER_FRONT - .012, .9), (-.05, LOCKER_FRONT, 1.1), CHARCOAL, "plastic", m.pick(.004, 0.))
    m.box((-.175, LOCKER_FRONT - .014, .96), (-.065, LOCKER_FRONT - .012, 1.08), DARK, "glass")
    if m.far:
        return
    m.box((-.165, LOCKER_FRONT - .015, 1.015), (-.075, LOCKER_FRONT - .014, 1.025), SIGNAL, "glow")
    m.box((-.17, LOCKER_FRONT - .016, .915), (-.07, LOCKER_FRONT - .012, .945), STAINLESS, "metal")


def locker_service(m: Model) -> None:
    front = face((0., LOCKER_FRONT, 0.), "-y")
    for a, b in (((-.26, .2), (.26, .212)), ((-.26, .848), (.26, .86)), ((-.26, .2), (-.248, .86)),
                 ((.248, .2), (.26, .86))):
        m.box((a[0], LOCKER_FRONT - .004, a[1]), (b[0], LOCKER_FRONT, b[1]), STAINLESS, "metal")
    louvre(m, front, -.2, .32, .2, .62, 8)
    m.cylinder((.2, LOCKER_FRONT - .004, .72), "Y", .012, .008, STAINLESS, "metal", m.seg(16, 8))
    if m.hero:
        for u, v in ((-.23, .23), (.23, .23), (-.23, .83), (.23, .83)):
            m.screw(Vector((u, LOCKER_FRONT, v)), Vector((0., -1., 0.)))


def locker_signs(m: Model) -> None:
    half = LOCKER_W / 2
    front = face((0., LOCKER_FRONT, 0.), "-y")
    icon_parcel(m, front, 0., 1.78, .12, OFF_WHITE, GRAPHITE)
    for sign, facing in ((-1., "-x"), (1., "+x")):
        side = face((sign * half, 0., 0.), facing)
        icon_parcel(m, side, 0., 1.62, .24, OFF_WHITE, GRAPHITE)
        icon_drone(m, side, 0., 1.18, .26, OFF_WHITE, GRAPHITE)
        icon_rover(m, side, 0., .78, .26, OFF_WHITE, GRAPHITE)


def locker_end(m: Model, w: float, d: float, h: float) -> None:
    half = LOCKER_W / 2
    locker_shell(m)
    m.slab((-half, LOCKER_FRONT, LOCKER_PLINTH), (half, LOCKER_FRONT + .02, LOCKER_CEILING + .02), GRAPHITE, "paint",
           m.pick(.003, 0.), dents=3, dent_depth=.0035, step=m.pick(.02, .04), inward=Vector((0., 1., 0.)))
    locker_crown(m)
    locker_screen(m)
    locker_keypad(m)
    locker_scanner(m)
    if not m.far:
        locker_service(m)
        locker_signs(m)
        m.sphere((0., LOCKER_FRONT - .03, LOCKER_CEILING + .005), .035, DARK, "glass", m.seg(24, 10), squash=.8)
    if m.hero:
        locker_fixings(m)
    solid(m, (-half, LOCKER_EAVE, 0.), (half, LOCKER_BACK, LOCKER_H))


def around(lo: Flat, hi: Flat, hole_lo: Flat, hole_hi: Flat) -> List[Tuple[Flat, Flat]]:
    if hi[0] <= hole_lo[0] or lo[0] >= hole_hi[0] or hi[1] <= hole_lo[1] or lo[1] >= hole_hi[1]:
        return [(lo, hi)]
    pieces: List[Tuple[Flat, Flat]] = []
    if lo[0] < hole_lo[0]:
        pieces.append((lo, (hole_lo[0], hi[1])))
    if hi[0] > hole_hi[0]:
        pieces.append(((hole_hi[0], lo[1]), hi))
    x0, x1 = max(lo[0], hole_lo[0]), min(hi[0], hole_hi[0])
    if lo[1] < hole_lo[1]:
        pieces.append(((x0, lo[1]), (x1, hole_lo[1])))
    if hi[1] > hole_hi[1]:
        pieces.append(((x0, hole_hi[1]), (x1, hi[1])))
    return [(a, b) for a, b in pieces if min(b[0] - a[0], b[1] - a[1]) > .01]


def studs(m: Model, lo: Flat, hi: Flat, z: float, pitch: float = .1) -> None:
    nx, ny = int((hi[0] - lo[0]) / pitch), int((hi[1] - lo[1]) / pitch)
    for i in range(nx):
        for j in range(ny):
            x = lo[0] + (hi[0] - lo[0]) * (i + .5) / nx
            y = lo[1] + (hi[1] - lo[1]) * (j + .5) / ny
            m.cylinder((x, y, z + .002), "Z", .013, .004, shade(DECK, 1.18), "rubber", 8)


def deck_tiles(m: Model, half: float, z: float, tile: float, hole: float) -> None:
    if m.far:
        for a, b in around((-half, -half), (half, half), (-hole, -hole), (hole, hole)):
            m.box((a[0], a[1], z - .025), (b[0], b[1], z), DECK, "rubber")
        return
    count = max(1, round(2 * half / tile))
    size = 2 * half / count
    for i in range(count):
        for j in range(count):
            lo = (-half + i * size + .003, -half + j * size + .003)
            hi = (lo[0] + size - .006, lo[1] + size - .006)
            for a, b in around(lo, hi, (-hole, -hole), (hole, hole)):
                m.box((a[0], a[1], z - .025), (b[0], b[1], z), DECK, "rubber", m.pick(.004, 0.))
                if m.hero:
                    studs(m, (a[0] + .02, a[1] + .02), (b[0] - .02, b[1] - .02), z)


def hatch_frame(m: Model, z: float, floor: float) -> None:
    inner, outer = HATCH / 2, HATCH / 2 + COAMING
    for a, b in (((-outer, -outer), (outer, -inner)), ((-outer, inner), (outer, outer)),
                 ((-outer, -inner), (-inner, inner)), ((inner, -inner), (outer, inner))):
        m.box((a[0], a[1], z - .03), (b[0], b[1], z + .003), STAINLESS, "metal", m.pick(.002, 0.))
    if m.far:
        return
    for sign in (-1., 1.):
        sheet(m, (sign * inner, -inner, floor), (sign * (inner + .015), inner, z - .03), INTERIOR, dents=0)
        sheet(m, (-inner - .015, sign * inner, floor), (inner + .015, sign * (inner + .015), z - .03), INTERIOR,
              dents=0)
    m.box((-inner, -inner, floor), (inner, inner, floor + .02), TYRE, "rubber", m.pick(.004, 0.))
    for y0, y1 in HATCH_BODY_KNUCKLES:
        m.cylinder((-inner, (y0 + y1) / 2, z), "Y", .012, y1 - y0 - .002, STEEL, "metal", m.seg(16, 8))
        m.box((-outer + .005, y0 + .002, z + .003), (-inner - .004, y1 - .002, z + .006), STEEL, "metal")


def pad_supports(m: Model) -> None:
    for x in (-1.25, 0., 1.25):
        for y in (-1.25, 0., 1.25):
            if x == 0. and y == 0.:
                continue
            m.box((x - .09, y - .09, 0.), (x + .09, y + .09, .02), TYRE, "rubber", m.pick(.004, 0.))
            m.cylinder((x, y, .145), "Z", .035, .25, GALV, "galvanised", m.seg(16, 8))
            m.box((x - .06, y - .06, .27), (x + .06, y + .06, PAD_DECK - .025), GALV, "galvanised")


def pad_skirt(m: Model) -> None:
    edge = PAD_HALF
    for sign in (-1., 1.):
        sheet(m, (-edge, sign * edge, .03), (edge, sign * (edge - .02), PAD_DECK - .025), CHARCOAL, dents=2)
        sheet(m, (sign * edge, -edge + .02, .03), (sign * (edge - .02), edge - .02, PAD_DECK - .025), CHARCOAL, dents=2)
    for facing, origin in (("-y", (0., -edge, 0.)), ("+y", (0., edge, 0.)), ("-x", (-edge, 0., 0.)),
                           ("+x", (edge, 0., 0.))):
        side = face(origin, facing)
        for u in (-.8, .8):
            louvre(m, side, u - .3, .08, u + .3, .25, 5)


def pad_marks(m: Model) -> None:
    if m.far:
        return
    stencil_ring(m, (0., 0.), 1.0, 1.08, PAD_DECK, OFF_WHITE)
    stencil_ring(m, (0., 0.), .52, .56, PAD_DECK, OFF_WHITE)
    deck = face((0., 0., PAD_DECK), "+z")
    for a in range(4):
        c, s = math.cos(a * math.pi / 2), math.sin(a * math.pi / 2)
        bar_pts = [(c * 1.16 - s * .04, s * 1.16 + c * .04), (c * 1.38 - s * .04, s * 1.38 + c * .04),
                   (c * 1.38 + s * .04, s * 1.38 - c * .04), (c * 1.16 + s * .04, s * 1.16 - c * .04)]
        paint(m, deck, bar_pts, OFF_WHITE, t=.002)
    for sx in (-1., 1.):
        for sy in (-1., 1.):
            cx, cy = sx * 1.3, sy * 1.3
            paint(m, deck, [(cx, cy), (cx - sx * .22, cy), (cx - sx * .22, cy - sy * .05), (cx - sx * .05, cy - sy * .05),
                            (cx - sx * .05, cy - sy * .22), (cx, cy - sy * .22)], OFF_WHITE, t=.002)


def pad_lights(m: Model) -> None:
    if m.far:
        return
    inset = PAD_HALF - .09
    for u in (-1., 0., 1.):
        for x, y in ((u, -inset), (u, inset), (-inset, u), (inset, u)):
            lamp(m, (x, y, PAD_DECK), .03, WARM)


def windsock(m: Model, foot: Vec3, height: float, direction: Vec3) -> None:
    x, y, z = foot
    top = z + height
    m.box((x - .07, y - .07, z), (x + .07, y + .07, z + .015), GALV, "galvanised")
    m.cylinder((x, y, z + height / 2), "Z", .022, height, GRAPHITE, "metal", m.seg(16, 8))
    m.cylinder((x, y, top + .02), "Z", .03, .04, STEEL, "metal", m.seg(16, 8))
    along = Vector(direction).normalized()
    start = Vector((x, y, top - .02)) + along * .05
    m.rod((x, y, top - .02), start, .006, STEEL, "metal", 6)
    bands = 5
    for k in range(bands):
        r0, r1 = .075 - k * .008, .075 - (k + 1) * .008
        centre = start + along * (.09 * k + .045)
        m.cylinder(centre, along, r0, .09, MAROON if k % 2 == 0 else OFF_WHITE, "fabric", m.seg(20, 8), top=r1)


def rooftop_pad(m: Model, w: float, d: float, h: float) -> None:
    if not m.far:
        pad_supports(m)
    pad_skirt(m)
    deck_tiles(m, PAD_HALF, PAD_DECK, .5, HATCH / 2 + COAMING)
    hatch_frame(m, PAD_DECK, .06)
    pad_marks(m)
    pad_lights(m)
    windsock(m, (1.36, 1.36, PAD_DECK), 1.35, (-.66, -.66, -.3))
    solid(m, (-PAD_HALF, -PAD_HALF, 0.), (PAD_HALF, PAD_HALF, PAD_DECK + .02))
    solid(m, (1.28, 1.28, PAD_DECK), (1.44, 1.44, PAD_DECK + 1.4))
    solid(m, (.98, .98, PAD_DECK + 1.05), (1.42, 1.42, PAD_DECK + 1.4))


def tread(m: Model, lo: Flat, hi: Flat, z: float, keep: Callable[[float, float], bool]) -> None:
    pitch = .04
    nx, ny = int((hi[0] - lo[0]) / pitch), int((hi[1] - lo[1]) / pitch)
    for i in range(nx):
        for j in range(ny):
            x = lo[0] + (i + .5) * (hi[0] - lo[0]) / nx
            y = lo[1] + (j + .5) * (hi[1] - lo[1]) / ny
            if not keep(x, y):
                continue
            turn = Matrix.Rotation(math.pi / 4 if (i + j) % 2 else -math.pi / 4, 4, "Z")
            m.block((.024, .006, .002), Matrix.Translation((x, y, z + .001)) @ turn, shade(GALV, 1.08), "galvanised")


def pad_hatch(m: Model, w: float, d: float, h: float) -> None:
    x0, x1, half = HATCH_GAP, HATCH - HATCH_GAP, HATCH / 2 - HATCH_GAP
    sheet(m, (x0, -half, -HATCH_T), (x1, half, 0.), GALV, "galvanised", dents=0)
    for y0, y1 in HATCH_LEAF_KNUCKLES:
        m.cylinder((0., (y0 + y1) / 2, 0.), "Y", .012, y1 - y0, STEEL, "metal", m.seg(16, 8))
        m.box((0., y0, 0.), (.08, y1, .003), STEEL, "metal")
    m.box((x1 - .06, -.07, -.006), (x1 - .02, .07, .001), DARK, "plastic")
    for y in (-.18, .18):
        m.box((x0 + .03, y - .012, -HATCH_T - .03), (x1 - .03, y + .012, -HATCH_T), GALV, "galvanised")
    if m.far:
        return
    top = face((0., 0., 0.), "+z")
    icon_parcel(m, top, HATCH / 2, .03, .13, OFF_WHITE, GALV)
    icon_arrow(m, top, HATCH / 2, -.14, .1, OFF_WHITE)
    m.cylinder((x1 - .04, 0., .001), "Z", .012, .004, STAINLESS, "metal", m.seg(16, 8))
    m.box((x0 + .01, -half + .01, -HATCH_T - .006), (x1 - .01, half - .01, -HATCH_T), TYRE, "rubber")
    if not m.hero:
        return
    tread(m, (x0 + .02, -half + .02), (x1 - .07, half - .02),
          0., lambda x, y: abs(x - HATCH / 2) > .11 or abs(y + .03) > .21)
    for k in range(6):
        u = x0 + .05 + k * (x1 - x0 - .1) / 5
        for y in (-half + .015, half - .015):
            m.screw(Vector((u, y, 0.)), Vector((0., 0., 1.)))


def mailbox_base(m: Model) -> None:
    m.box((-.28, -.28, 0.), (.28, .28, .12), CONCRETE, "concrete", m.pick(.012, 0.))
    m.box((-.2, -.2, .12), (.2, .2, .14), GALV, "galvanised", m.pick(.003, 0.))
    for sx in (-1., 1.):
        for sy in (-1., 1.):
            m.bolt(Vector((sx * .15, sy * .15, .14)), Vector((0., 0., 1.)), STEEL, 1.4)
    cuboid(m, (-.1, -.1, .14), (.1, .1, MAILBOX_CABINET[0]), GRAPHITE, "paint", m.pick(.012, 0.))
    cuboid(m, (-.1, -.1, MAILBOX_CABINET[1]), (.1, .1, MAILBOX_NECK), GRAPHITE, "paint", m.pick(.012, 0.))
    m.box((-.102, -.102, .3), (.102, .102, .35), REFLECT, "paint")
    if not m.hero:
        return
    m.slab((-.07, .1, 2.0), (.07, .104, 2.3), CHARCOAL, "paint", .002)
    for u in (-.055, .055):
        for z in (2.015, 2.285):
            m.screw(Vector((u, .104, z)), Vector((0., 1., 0.)))


def mailbox_cabinet(m: Model) -> None:
    z0, z1 = MAILBOX_CABINET
    hx, hy = .34, .3
    for sign in (-1., 1.):
        sheet(m, (sign * hx, -hy, z0), (sign * (hx - .02), hy, z1), WHITE, dents=2)
    sheet(m, (-hx + .02, hy - .02, z0), (hx - .02, hy, z1), WHITE, dents=2)
    sheet(m, (-hx + .02, -hy, z0), (hx - .02, -hy + .02, z1), WHITE, dents=1)
    sheet(m, (-hx - .02, -hy - .02, z1), (hx + .02, hy + .02, z1 + .03), GRAPHITE, dents=0)
    m.box((-hx + .02, -hy + .02, z0), (hx - .02, hy - .02, z0 + .02), GRAPHITE, "paint")
    door = -hy - .012
    sheet(m, (-.27, door, z0 + .06), (.27, -hy, z1 - .2), shade(WHITE, .96), dents=1)
    m.box((.2, door - .012, z0 + .3), (.22, door, z0 + .44), STAINLESS, "metal", m.pick(.003, 0.))
    cuboid(m, (-.26, door, z1 - .18), (.26, -hy, z1 - .04), DARK, "plastic", m.pick(.004, 0.))
    m.box((-.24, door - .002, z1 - .16), (-.02, door, z1 - .06), SCREEN, "glass")
    if m.far:
        return
    m.box((.16, door - .003, z1 - .12), (.18, door - .002, z1 - .1), SIGNAL, "glow")
    lens(m, (.06, door, z1 - .11), (0., -1., 0.), .02)
    front = face((0., door, 0.), "-y")
    icon_parcel(m, front, 0., z0 + .48, .12, GRAPHITE, WHITE)
    for sign, facing in ((-1., "-x"), (1., "+x")):
        icon_drone(m, face((sign * hx, 0., 0.), facing), 0., (z0 + z1) / 2, .3, GRAPHITE, WHITE)


def mailbox_head(m: Model) -> None:
    half = MAILBOX_HEAD
    loft(m, [(MAILBOX_NECK, .1, .1, .02), (MAILBOX_NECK + .04, .13, .13, .03), (MAILBOX_RING, half, half, .05)],
         m.seg(8, 3), GRAPHITE, "paint")
    for sign in (-1., 1.):
        sheet(m, (-half, sign * half, MAILBOX_RING), (half, sign * (half - .02), MAILBOX_DECK - .025), WHITE, dents=1)
        sheet(m, (sign * half, -half + .02, MAILBOX_RING), (sign * (half - .02), half - .02, MAILBOX_DECK - .025), WHITE,
              dents=1)
    m.box((-half, -half - .002, MAILBOX_DECK - .07), (half, -half, MAILBOX_DECK - .06), COOL, "glow")
    deck_tiles(m, half, MAILBOX_DECK, .3, HATCH / 2 + COAMING)
    hatch_frame(m, MAILBOX_DECK, MAILBOX_RING + .02)
    corner = half - .04
    m.cylinder((corner, corner, MAILBOX_DECK + .07), "Z", .008, .14, GRAPHITE, "metal", m.seg(10, 6))
    m.sphere((corner, corner, MAILBOX_DECK + .155), .022, AMBER, "glow", m.seg(16, 8))
    if m.far:
        return
    for x, y in ((-corner, -corner), (corner, -corner), (-corner, corner)):
        lamp(m, (x, y, MAILBOX_DECK), .02, WARM)
    for u in (-.2, 0., .2):
        for x, y in ((u, -corner), (u, corner), (-corner, u), (corner, u)):
            m.box((x - .01, y - .01, MAILBOX_DECK), (x + .01, y + .01, MAILBOX_DECK + .006), WARM, "glow")


def pole_mailbox(m: Model, w: float, d: float, h: float) -> None:
    mailbox_base(m)
    mailbox_cabinet(m)
    mailbox_head(m)
    solid(m, (-.28, -.28, 0.), (.28, .28, MAILBOX_CABINET[0]))
    solid(m, (-.36, -.34, MAILBOX_CABINET[0]), (.36, .32, MAILBOX_CABINET[1] + .03))
    solid(m, (-.1, -.1, MAILBOX_CABINET[1]), (.1, .1, MAILBOX_NECK))
    solid(m, (-MAILBOX_HEAD, -MAILBOX_HEAD, MAILBOX_NECK), (MAILBOX_HEAD, MAILBOX_HEAD, MAILBOX_DECK + .18))


def mat_surface(m: Model) -> None:
    x0, x1, half = MAT
    m.box((x0, -half, 0.), (x1, half, .018), MAT_RUBBER, "rubber", m.pick(.006, 0.))
    if m.far:
        return
    cx = (x0 + x1) / 2
    stencil_ring(m, (cx, 0.), .6, .66, .018, OFF_WHITE)
    stencil_ring(m, (cx, 0.), .26, .29, .018, OFF_WHITE)
    top = face((0., 0., .018), "+z")
    for a in range(4):
        c, s = math.cos(a * math.pi / 2), math.sin(a * math.pi / 2)
        paint(m, top, [(cx + c * .7 - s * .025, s * .7 + c * .025), (cx + c * .82 - s * .025, s * .82 + c * .025),
                       (cx + c * .82 + s * .025, s * .82 - c * .025), (cx + c * .7 + s * .025, s * .7 - c * .025)],
              OFF_WHITE, t=.002)
    if not m.hero:
        return
    nx, ny = int((x1 - x0 - .06) / .06), int((2 * half - .06) / .06)
    for i in range(nx):
        for j in range(ny):
            x = x0 + .03 + (i + .5) * (x1 - x0 - .06) / nx
            y = -half + .03 + (j + .5) * (2 * half - .06) / ny
            m.cylinder((x, y, .0195), "Z", .013, .003, shade(MAT_RUBBER, 1.2), "rubber", 8)
    m.tube([(x0 + .01, -half + .01, .02), (x1 - .01, -half + .01, .02), (x1 - .01, half - .01, .02),
            (x0 + .01, half - .01, .02), (x0 + .01, -half + .01, .02)], .01, KHAKI, "fabric", 8)


def mat_weight(m: Model, x: float, y: float) -> None:
    m.box((x - .11, y - .11, .018), (x + .11, y + .11, .1), IRON, "metal", m.pick(.012, 0.))
    if m.far:
        return
    m.tube([(x - .05, y, .1), (x - .05, y, .15), (x + .05, y, .15), (x + .05, y, .1)], .009, STEEL, "metal",
           m.seg(10, 6))
    lamp(m, (x + math.copysign(.075, x - (MAT[0] + MAT[1]) / 2), y + math.copysign(.075, y), .1), .018, WARM)
    if m.hero:
        for u in (-.08, .08):
            for v in (-.08, .08):
                m.bolt(Vector((x + u, y + v, .1)), Vector((0., 0., 1.)), STEEL, .9)


def drop_bin(m: Model) -> None:
    cx, half = BIN_CENTRE, BIN_HALF
    seg = m.seg(8, 3)
    loft(m, [(0., half + .05, half + .05, .08), (.04, half + .05, half + .05, .08)], seg, GRAPHITE, "plastic", cx)
    levels = [(.04, half, half, .07), (BIN_TOP - .04, half, half, .07), (BIN_TOP - .03, half + .012, half + .012, .075),
              (BIN_TOP, half + .012, half + .012, .075)]
    tub(m, levels, (half - .05, half - .05, .04), BIN_FLOOR - .03, seg, SAGE, "plastic", (shade(SAGE, .62), "plastic"),
        cx)
    m.box((cx - half + .06, -half + .06, BIN_FLOOR - .03), (cx + half - .06, half - .06, BIN_FLOOR), TYRE, "rubber",
          m.pick(.006, 0.))
    if m.far:
        return
    for sign in (-1., 1.):
        near, far = sign * (half + .005), sign * (half + .15)
        m.lumpy((cx - .24, min(near, far), 0.), (cx + .24, max(near, far), .16), KHAKI, "fabric", 6 if m.hero else 2, .012,
                7 if sign > 0 else 3)
    icon_drone(m, face((cx + half, 0., 0.), "+x"), 0., .34, .26, OFF_WHITE, SAGE)


def courtyard_mat(m: Model, w: float, d: float, h: float) -> None:
    x0, x1, half = MAT
    mat_surface(m)
    for x in (x0 + .13, x1 - .13):
        for y in (-half + .13, half - .13):
            mat_weight(m, x, y)
    drop_bin(m)
    solid(m, (x0, -half, 0.), (x1, half, .02))
    for x in (x0 + .13, x1 - .13):
        for y in (-half + .13, half - .13):
            solid(m, (x - .11, y - .11, 0.), (x + .11, y + .11, .17))
    solid(m, (BIN_CENTRE - BIN_HALF - .05, -BIN_HALF - .15, 0.), (BIN_CENTRE + BIN_HALF + .05, BIN_HALF + .15, BIN_TOP))


def balcony_railing(m: Model) -> None:
    m.box((-.8, -.04, 0.), (.8, .04, .1), GRAPHITE, "metal", m.pick(.004, 0.))
    for x in BALCONY_POSTS:
        cuboid(m, (x - .025, -.025, .1), (x + .025, .025, BALCONY_RAIL - .04), GRAPHITE, "metal", m.pick(.004, 0.))
    for a, b in zip(BALCONY_POSTS, BALCONY_POSTS[1:]):
        m.box((a + .035, -.006, .12), (b - .035, .006, BALCONY_RAIL - .09), RAIL_GLASS, "clear")
        if m.hero:
            for x in (a + .045, b - .045):
                for z in (.2, BALCONY_RAIL - .17):
                    m.box((x - .012, -.012, z - .02), (x + .012, .012, z + .02), STAINLESS, "metal", .002)
    m.cylinder((0., 0., BALCONY_RAIL - .02), "X", .03, 1.62, STAINLESS, "metal", m.seg(24, 10))


def balcony_tray(m: Model) -> None:
    hx, hy = BALCONY_TRAY
    floor = BALCONY_FLOOR
    m.slab((-hx, -hy, floor - .02), (hx, hy, floor), WHITE, "paint", m.pick(.003, 0.), dents=1, dent_depth=.002,
           step=m.pick(.02, .04))
    for sign in (-1., 1.):
        sheet(m, (sign * hx, -hy, floor), (sign * (hx - .015), hy, floor + .07), WHITE, dents=0)
    sheet(m, (-hx + .015, -hy, floor), (hx - .015, -hy + .015, floor + .07), WHITE, dents=0)
    sheet(m, (-hx + .015, hy - .015, floor), (hx - .015, hy, floor + .035), WHITE, dents=0)
    m.box((-hx, -hy - .004, floor + .045), (hx, -hy, floor + .055), WARM, "glow")
    for x in (-.3, .3):
        m.box((x - .04, -.045, BALCONY_RAIL - .08), (x + .04, .045, floor - .02), CHARCOAL, "metal", m.pick(.004, 0.))
    if m.far:
        return
    stencil_ring(m, (0., 0.), .27, .3, floor, GRAPHITE)
    icon_parcel(m, face((0., 0., floor), "+z"), 0., 0., .14, GRAPHITE, WHITE)
    for x in (-.26, .26):
        for sign in (-1., 1.):
            bar(m, (x, sign * .34, floor - .02), (x, sign * .03, .62), .03, .012, (1., 0., 0.), CHARCOAL, "metal")
            m.box((x - .03, sign * .025 - .006, .58), (x + .03, sign * .025 + .006, .66), CHARCOAL, "metal")
    if m.hero:
        tray_perforations(m, hx - .04, hy - .04, floor)
        for x in (-.3, .3):
            for y in (-.03, .03):
                m.bolt(Vector((x, y, floor)), Vector((0., 0., 1.)), STEEL, .8)


def tray_perforations(m: Model, hx: float, hy: float, z: float) -> None:
    pitch = .025
    nx, ny = int(2 * hx / pitch), int(2 * hy / pitch)
    for i in range(nx):
        for j in range(ny):
            x = -hx + (i + .5) * 2 * hx / nx
            y = -hy + (j + .5) * 2 * hy / ny
            if .24 < math.hypot(x, y) < .33:
                continue
            m.cylinder((x, y, z + .0004), "Z", .006, .0008, DARK, "paint", 8)


def balcony_shelf(m: Model, w: float, d: float, h: float) -> None:
    balcony_railing(m)
    balcony_tray(m)
    solid(m, (-.8, -.05, 0.), (.8, .05, BALCONY_RAIL))
    solid(m, (-BALCONY_TRAY[0], -BALCONY_TRAY[1], BALCONY_RAIL - .08), (BALCONY_TRAY[0], BALCONY_TRAY[1],
                                                                        BALCONY_FLOOR + .07))
    for x in (-.26, .26):
        solid(m, (x - .03, -.36, .56), (x + .03, .36, BALCONY_RAIL))


def dock_tower(m: Model) -> None:
    x0, x1 = DOCK_TOWER
    cx, hx = (x0 + x1) / 2, (x1 - x0) / 2
    m.box((x0 - .02, -.46, 0.), (x1 + .02, .46, .03), GRAPHITE, "metal", m.pick(.004, 0.))
    levels = [(.03, hx, .42, .06), (.5, hx, .42, .07), (.56, hx - .01, .41, .07), (DOCK_TOP, hx - .04, .38, .05)]
    if not m.hero:
        levels = [levels[0], levels[2], levels[3]]
    loft(m, levels, m.seg(8, 3), WHITE, "plastic", cx)
    m.box((x1 - .01, -.3, .3), (x1 + .004, .3, .52), GRAPHITE, "plastic", m.pick(.004, 0.))
    m.box((x1, -.36, .24), (DOCK_FACE - .015, .36, .29), TYRE, "rubber", m.pick(.006, 0.))
    m.box((x1, -.14, .15), (DOCK_FACE - .03, .14, .23), DARK, "plastic", m.pick(.004, 0.))
    for y0, y1 in DOCK_CONTACTS:
        cuboid(m, (DOCK_FACE - .03, y0, .17), (DOCK_FACE, y1, .21), COPPER, "metal", m.pick(.002, 0.))
    status(m, (x1, -.25, .53), (x1 + .004, .25, .55))
    m.cylinder((x0 - .03, 0., .12), "Z", .035, .24, GRAPHITE, "metal", m.seg(16, 8))
    m.cylinder((x0 - .03, 0., .015), "Z", .06, .03, GALV, "galvanised", m.seg(16, 8))
    m.box((x0 - .02, -.44, DOCK_TOP), (x1, .44, DOCK_TOP + .025), CHARCOAL, "paint", m.pick(.006, 0.))


def dock_rails(m: Model) -> None:
    x0, x1 = DOCK_TOWER[1], DOCK_REACH
    for sign in (-1., 1.):
        y = sign * DOCK_RAIL_Y
        m.box((x0, y - .03, 0.), (x1 - .16, y + .03, .06), GRAPHITE, "rubber", m.pick(.008, 0.))
        a, b = Vector((x1 - .16, y, .03)), Vector((x1, y + sign * .07, .03))
        m.block(((b - a).length, .06, .06), Matrix.Translation((a + b) / 2) @ basis(b - a, Vector((0., 0., 1.))),
                GRAPHITE, "rubber", m.pick(.008, 0.))
        if m.far:
            continue
        for k in range(5):
            x = x0 + .08 + k * .16
            m.box((x - .02, y - .012, .06), (x + .02, y + .012, .064), WARM, "glow")


def dock_details(m: Model) -> None:
    x0, x1 = DOCK_TOWER
    m.box((x1, -.11, .36), (x1 + .007, .11, .48), SCREEN, "glass")
    icon_rover(m, face((x1 + .007, 0., 0.), "+x"), 0., .42, .12, COOL, SCREEN)
    for sign, facing in ((-1., "-y"), (1., "+y")):
        louvre(m, face(((x0 + x1) / 2, sign * .42, 0.), facing), -.1, .1, .1, .4, 6)
    if not m.hero:
        return
    for x in (x0 + .03, x1 - .03):
        for y in (-.43, .43):
            m.bolt(Vector((x, y, .03)), Vector((0., 0., 1.)), STEEL, 1.1)
    for k in range(5):
        y = -.2 + k * .1
        m.screw(Vector((x1 + .004, y, .31)), Vector((1., 0., 0.)))


def rover_dock(m: Model, w: float, d: float, h: float) -> None:
    dock_tower(m)
    dock_rails(m)
    if not m.far:
        dock_details(m)
    solid(m, (DOCK_TOWER[0] - .06, -.46, 0.), (DOCK_FACE, .46, DOCK_TOP + .025))
    for sign in (-1., 1.):
        solid(m, (DOCK_TOWER[1], sign * (DOCK_RAIL_Y - .04), 0.), (DOCK_REACH, sign * (DOCK_RAIL_Y + .11), .065))


def nest_body(m: Model) -> None:
    hx, hy = NEST_HALF
    m.box((-hx - .04, -hy - .04, .02), (hx + .04, hy + .04, .08), GALV, "galvanised", m.pick(.004, 0.))
    for sign in (-1., 1.):
        sheet(m, (-hx, sign * hy, .08), (hx, sign * (hy - .02), NEST_RIM), WHITE, dents=2)
        sheet(m, (sign * hx, -hy + .02, .08), (sign * (hx - .02), hy - .02, NEST_RIM), WHITE, dents=2)
    cuboid(m, (-hx - .01, -hy - .01, NEST_RIM), (hx + .01, hy + .01, NEST_PLATE - .02), GRAPHITE, "paint",
           m.pick(.004, 0.))
    m.box((-hx + .02, -hy + .02, NEST_PLATE - .03), (hx - .02, hy - .02, NEST_PLATE), NEST_DECK, "plastic")
    for sx in (-1., 1.):
        for sy in (-1., 1.):
            m.box((sx * hx - .06, sy * hy - .06, 0.), (sx * hx + .06, sy * hy + .06, .02), TYRE, "rubber")


def nest_plate(m: Model) -> None:
    hx, hy = NEST_HALF
    for x in (-.3, -.12, .12, .3):
        m.box((x - .02, -hy + .1, NEST_PLATE), (x + .02, hy - .1, NEST_PLATE + .0015), COPPER, "metal")
    for sign in (-1., 1.):
        m.box((-hx + .05, sign * (hy - .06) - .015, NEST_PLATE), (hx - .05, sign * (hy - .06) + .015, NEST_PLATE + .03),
              CHARCOAL, "metal", m.pick(.004, 0.))
        m.box((sign * (hx - .06) - .015, -hy + .1, NEST_PLATE), (sign * (hx - .06) + .015, hy - .1, NEST_PLATE + .03),
              CHARCOAL, "metal", m.pick(.004, 0.))
    if m.far:
        return
    stencil_ring(m, (0., 0.), .36, .39, NEST_PLATE, OFF_WHITE)
    if m.hero:
        for k in range(12):
            a = math.tau * k / 12
            m.screw(Vector((.45 * math.cos(a), .42 * math.sin(a), NEST_PLATE)), Vector((0., 0., 1.)))


def nest_mast(m: Model) -> None:
    x, y = NEST_MAST
    m.cylinder((x, y, (NEST_PLATE + .64 + .3) / 2), "Z", .014, NEST_PLATE + .64 - .3, GRAPHITE, "metal", m.seg(12, 6))
    for z in (.36, .7):
        m.box((x - .03, NEST_HALF[1], z - .025), (x + .03, y + .012, z + .025), CHARCOAL, "metal")
    m.cylinder((x, y, NEST_PLATE + .66), "Z", .04, .03, OFF_WHITE, "plastic", m.seg(20, 8))
    m.sphere((x, y, NEST_PLATE + .69), .014, AMBER, "glow", m.seg(12, 6))
    if m.far:
        return
    for k in range(3):
        a = math.tau * k / 3
        tip = Vector((x + .07 * math.cos(a), y + .07 * math.sin(a), NEST_PLATE + .6))
        m.rod((x, y, NEST_PLATE + .6), tip, .003, STEEL, "metal", 6)
        m.sphere(tip, .018, CHARCOAL, "plastic", m.seg(12, 6), squash=.7)


def nest_vents(m: Model) -> None:
    hx, hy = NEST_HALF
    for sign, facing in ((-1., "-y"), (1., "+y")):
        louvre(m, face((0., sign * hy, 0.), facing), -.35, .25, .35, .6, 7)
    front = face((0., -hy, 0.), "-y")
    icon_drone(m, front, .48, .45, .16, GRAPHITE, WHITE)
    m.box((-.5, -hy - .004, .12), (-.4, -hy, .2), STAINLESS, "metal")
    if m.hero:
        for x in (-hx + .04, hx - .04):
            for z in (.14, .4, .66):
                m.rivet(Vector((x, -hy, z)), Vector((0., -1., 0.)))


def drone_nest(m: Model, w: float, d: float, h: float) -> None:
    nest_body(m)
    nest_skirt(m)
    nest_status(m)
    nest_plate(m)
    for side in (-1., 1.):
        nest_lid(m, side)
    nest_mast(m)
    if not m.far:
        nest_vents(m)
    hx, hy = NEST_HALF
    solid(m, (-hx - .04, -hy - .04, 0.), (hx + .04, hy + .04, NEST_PLATE + .03))
    for side in (-1., 1.):
        solid(m, (side * (hx - .06), -hy - .04, NEST_RIM), (side * (hx + .2), hy + .04, NEST_RIM + .8))
    solid(m, (NEST_MAST[0] - .1, hy, .3), (NEST_MAST[0] + .1, NEST_MAST[1] + .1, NEST_PLATE + .72))


def posed(m: Model, matrix: Matrix, build: Callable[[], None]) -> None:
    start = len(m.bm.verts)
    build()
    bmesh.ops.transform(m.bm, matrix=matrix, verts=list(m.bm.verts)[start:])


def status(m: Model, a: Vec3, b: Vec3, bay: int = 0) -> None:
    cuboid(m, a, b, STATUS[bay], "glow")


def landing_plate(m: Model, centre: Flat, half: Flat, top: float, rails: int = 4) -> None:
    cx, cy = centre
    hx, hy = half
    sheet(m, (cx - hx, cy - hy, top - .03), (cx + hx, cy + hy, top), NEST_DECK, "plastic", dents=0)
    for k in range(rails):
        x = cx - hx * .6 + k * 1.2 * hx / max(1, rails - 1)
        m.box((x - .018, cy - hy * .78, top), (x + .018, cy + hy * .78, top + .0015), COPPER, "metal")
    if m.far:
        return
    deck = face((0., 0., top), "+z")
    inset, band = .035, .025
    for a, b in (((cx - hx + inset, cy - hy + inset), (cx + hx - inset, cy - hy + inset + band)),
                 ((cx - hx + inset, cy + hy - inset - band), (cx + hx - inset, cy + hy - inset)),
                 ((cx - hx + inset, cy - hy + inset + band), (cx - hx + inset + band, cy + hy - inset - band)),
                 ((cx + hx - inset - band, cy - hy + inset + band), (cx + hx - inset, cy + hy - inset - band))):
        paint(m, deck, rect(a[0], a[1], b[0], b[1]), OFF_WHITE, t=.001)
    stencil_ring(m, centre, min(hx, hy) * .5, min(hx, hy) * .5 + .02, top, OFF_WHITE)


def icon_bolt(m: Model, side: Side, u: float, v: float, s: float, color: str) -> None:
    paint(m, side, [(u + s * .1, v + s * .5), (u - s * .25, v - s * .05), (u - s * .02, v - s * .05), (u - s * .12, v - s * .5),
                    (u + s * .25, v + s * .08), (u + s * .02, v + s * .08)], color)


def nest_skirt(m: Model) -> None:
    hx, hy = NEST_HALF
    loft(m, [(NEST_RIM - .09, hx + .045, hy + .045, .05), (NEST_RIM - .085, hx + .045, hy + .045, .05),
             (NEST_RIM, hx + .012, hy + .012, .02)], m.seg(6, 2), TYRE, "rubber")
    m.box((.3, hy, .14), (.38, hy + .02, .22), CHARCOAL, "plastic", m.pick(.004, 0.))
    m.tube([(.34, hy + .02, .18), (.34, hy + .07, .18), (.34, hy + .07, .06)], .016, GRAPHITE, "rubber", m.seg(12, 6))
    m.box((.28, hy + .02, 0.), (.4, hy + .12, .06), GALV, "galvanised", m.pick(.004, 0.))


def nest_status(m: Model) -> None:
    hx, hy = NEST_HALF
    for sign in (-1., 1.):
        status(m, (-.3, sign * (hy + .012), NEST_RIM - .065), (.3, sign * (hy + .018), NEST_RIM - .035))
        status(m, (-.45, sign * (hy - .01), NEST_PLATE - .02), (.45, sign * (hy + .008), NEST_PLATE - .016))


def nest_lid_shell(m: Model, side: float) -> None:
    span, length = NEST_HALF[0], 2 * NEST_HALF[1] + .08
    tip = -side * span
    sheet(m, (tip, -length / 2, 0.), (0., length / 2, .022), WHITE, "plastic", dents=2)
    sheet(m, (tip, -length / 2, -.03), (tip + side * .02, length / 2, 0.), WHITE, "plastic", dents=0)
    for sign in (-1., 1.):
        sheet(m, (tip, sign * length / 2, -.1), (0., sign * (length / 2 - .02), 0.), WHITE, "plastic", dents=1)
    if m.far:
        return
    sheet(m, (tip + side * .03, -length / 2 + .03, -.012), (-side * .03, length / 2 - .03, -.004), shade(WHITE, .82),
          "plastic", dents=1)
    for y in (-.3, .3):
        m.box((min(tip, 0.) + .05, y - .015, -.04), (max(tip, 0.) - .05, y + .015, -.012), shade(WHITE, .9), "plastic")
    for y in (-.4, 0., .4):
        m.box((min(0., -side * .07), y - .03, -.004), (max(0., -side * .07), y + .03, .028), CHARCOAL, "metal")
        m.cylinder((0., y, 0.), "Y", .016, .06, STEEL, "metal", m.seg(16, 8))
    if m.hero:
        for k in range(8):
            x = tip + side * (.06 + k * (span - .12) / 7)
            for sign in (-1., 1.):
                m.rivet(Vector((x, sign * (length / 2 - .04), .022)), Vector((0., 0., 1.)))


def nest_lid(m: Model, side: float) -> None:
    hinge = Matrix.Translation((side * NEST_HALF[0], 0., NEST_HINGE)) @ Matrix.Rotation(side * NEST_OPEN, 4, "Y")
    posed(m, hinge, lambda: nest_lid_shell(m, side))
    if m.far:
        return
    for sign in (-1., 1.):
        anchor = Vector((side * (NEST_HALF[0] + .012), sign * (NEST_HALF[1] - .05), NEST_RIM - .15))
        m.box((side * NEST_HALF[0] - .006, anchor.y - .02, anchor.z - .03), (side * NEST_HALF[0] + .006, anchor.y + .02,
                                                                            anchor.z + .03), CHARCOAL, "metal")
        m.rod(anchor, hinge @ Vector((-side * .3, sign * (NEST_HALF[1] - .05), -.01)), .008, STEEL, "metal",
              m.seg(10, 6))


def charge_frame(m: Model) -> None:
    x0, x1, hy = CHARGE_DECK
    top = CHARGE_LAND
    lines = [min(max(x0 + CHARGE_BAY * k, x0 + .05), x1 - .05) for k in range(CHARGE_BAYS + 1)]
    for x in lines:
        for y in (-hy + .06, hy - .06):
            m.box((x - .03, y - .03, .02), (x + .03, y + .03, top - .11), GALV, "galvanised", m.pick(.003, 0.))
            m.box((x - .08, y - .08, 0.), (x + .08, y + .08, .02), TYRE, "rubber", m.pick(.004, 0.))
        m.box((x - .03, -hy + .03, top - .11), (x + .03, hy - .03, top - .03), GALV, "galvanised")
    for y in (-hy + .06, hy - .06):
        m.box((x0, y - .04, top - .11), (x1, y + .04, top - .03), GALV, "galvanised", m.pick(.003, 0.))
    for sign in (-1., 1.):
        sheet(m, (x0, sign * hy, top - .12), (x1, sign * (hy - .015), top - .005), CHARCOAL, dents=1)
    for outer, inner in ((x0, x0 + .015), (x1, x1 - .015)):
        sheet(m, (outer, -hy + .015, top - .12), (inner, hy - .015, top - .005), CHARCOAL, dents=1)
    if m.far:
        return
    for a, b in zip(lines, lines[1:]):
        for y in (-hy + .06, hy - .06):
            bar(m, (a + .03, y, .06), (b - .03, y, top - .13), .04, .012, (0., 1., 0.), GALV, "galvanised")
    m.box((x0 + .05, -.08, top - .16), (x1 - .05, .08, top - .12), GALV, "galvanised")


def charge_bays(m: Model) -> None:
    x0, x1, hy = CHARGE_DECK
    top = CHARGE_LAND
    for k, cx in enumerate(charge_centres()):
        landing_plate(m, (cx, 0.), CHARGE_PLATE, top)
        status(m, (cx - .22, hy - .05, top - .005), (cx + .22, hy - .02, top + .004), k)
        status(m, (cx - .22, hy, top - .09), (cx + .22, hy + .006, top - .06), k)
        if not m.far:
            deck = face((0., 0., top), "+z")
            for p in range(k + 1):
                u = cx - .06 * k / 2 + .06 * p
                paint(m, deck, rect(u - .018, -CHARGE_PLATE[1] + .07, u + .018, -CHARGE_PLATE[1] + .106), OFF_WHITE,
                      t=.001)
    edges = [x0] + [cx + CHARGE_PLATE[0] for cx in charge_centres()]
    starts = [cx - CHARGE_PLATE[0] for cx in charge_centres()] + [x1]
    for a, b in zip(edges, starts):
        if b - a > .02:
            grating(m, (a + .004, -hy + .015), (b - .004, hy - .015), top - .006)
    for sign in (-1., 1.):
        grating(m, (x0 + .004, sign * (CHARGE_PLATE[1] + .004)), (x1 - .004, sign * (hy - .015)), top - .006)


def grating(m: Model, a: Flat, b: Flat, top: float) -> None:
    lo = (min(a[0], b[0]), min(a[1], b[1]))
    hi = (max(a[0], b[0]), max(a[1], b[1]))
    if not m.hero:
        m.box((lo[0], lo[1], top - .025), (hi[0], hi[1], top), GALV, "galvanised")
        return
    m.box((lo[0], lo[1], top - .03), (hi[0], hi[1], top - .025), shade(GALV, .6), "galvanised")
    along_x = hi[0] - lo[0] >= hi[1] - lo[1]
    span = hi[1] - lo[1] if along_x else hi[0] - lo[0]
    count = max(2, int(span / .03))
    for k in range(count + 1):
        t = k / count
        if along_x:
            y = lo[1] + t * span
            m.box((lo[0], y - .002, top - .025), (hi[0], y + .002, top), GALV, "galvanised")
            continue
        x = lo[0] + t * span
        m.box((x - .002, lo[1], top - .025), (x + .002, hi[1], top), GALV, "galvanised")
    length = hi[0] - lo[0] if along_x else hi[1] - lo[1]
    for k in range(int(length / .1) + 1):
        s = (lo[0] if along_x else lo[1]) + k * length / max(1, int(length / .1))
        if along_x:
            m.box((s - .0015, lo[1], top - .012), (s + .0015, hi[1], top - .002), GALV, "galvanised")
            continue
        m.box((lo[0], s - .0015, top - .012), (hi[0], s + .0015, top - .002), GALV, "galvanised")


def charge_centres() -> List[float]:
    x0 = CHARGE_DECK[0]
    return [x0 + CHARGE_BAY * (k + .5) for k in range(CHARGE_BAYS)]


def charge_cabinet(m: Model) -> None:
    x0, x1 = CHARGE_CABINET
    hy, h = .3, CHARGE_CABINET_H
    m.box((x0 - .03, -hy - .03, 0.), (x1 + .03, hy + .03, .1), CONCRETE, "concrete", m.pick(.01, 0.))
    for sign in (-1., 1.):
        sheet(m, (x0, sign * hy, .1), (x1, sign * (hy - .02), h), CABINET, dents=2)
    for outer, inner in ((x0, x0 + .02), (x1, x1 - .02)):
        sheet(m, (outer, -hy + .02, .1), (inner, hy - .02, h), CABINET, dents=2)
    cuboid(m, (x0 - .03, -hy - .04, h), (x1 + .03, hy + .03, h + .04), CHARCOAL, "paint", m.pick(.006, 0.))
    m.box((x0 + .04, -hy - .012, .16), (x1 - .04, -hy, h - .06), shade(CABINET, .95), "paint", m.pick(.003, 0.))
    m.box((x1 - .1, -hy - .03, .62), (x1 - .08, -hy - .012, .8), STAINLESS, "metal", m.pick(.003, 0.))
    if m.far:
        return
    front = face((0., -hy - .012, 0.), "-y")
    cx = (x0 + x1) / 2
    louvre(m, front, cx - .2, .22, cx + .2, .42, 6)
    louvre(m, front, cx - .2, h - .3, cx + .2, h - .12, 5)
    icon_bolt(m, front, cx, .78, .14, OFF_WHITE)
    m.box((cx - .1, -hy - .016, .98), (cx + .1, -hy - .012, 1.06), SCREEN, "glass")
    m.box((cx - .08, -hy - .017, 1.0), (cx - .02, -hy - .016, 1.012), SIGNAL, "glow")
    m.tube([(x1, 0., .45), (CHARGE_DECK[0] + .05, 0., .45)], .025, GRAPHITE, "rubber", m.seg(12, 6))
    if m.hero:
        for x in (x0 + .06, x1 - .06):
            for z in (.2, h - .1):
                m.screw(Vector((x, -hy - .012, z)), Vector((0., -1., 0.)))


def charge_deck(m: Model, w: float, d: float, h: float) -> None:
    charge_frame(m)
    charge_bays(m)
    charge_cabinet(m)
    if not m.far:
        x0, x1, hy = CHARGE_DECK
        for x, y in ((x0 + .04, -hy + .04), (x1 - .04, -hy + .04), (x0 + .04, hy - .04), (x1 - .04, hy - .04)):
            lamp(m, (x, y, CHARGE_LAND), .018, WARM)
    x0, x1, hy = CHARGE_DECK
    solid(m, (x0, -hy, 0.), (x1, hy, CHARGE_LAND + .01))
    solid(m, (CHARGE_CABINET[0] - .03, -.34, 0.), (CHARGE_CABINET[1] + .03, .33, CHARGE_CABINET_H + .04))


def battery(m: Model, x: float, y: float, z: float) -> None:
    hx, hy, h = BATTERY[0] / 2, BATTERY[1] / 2, BATTERY[2]
    seg = m.seg(4, 1)
    loft(m, [(z, hx - .004, hy - .004, .01), (z + .004, hx, hy, .014), (z + h - .004, hx, hy, .014),
             (z + h, hx - .004, hy - .004, .01)], seg, GRAPHITE, "plastic", x, y)
    loft(m, [(z + .028, hx + .001, hy + .001, .0145), (z + .04, hx + .001, hy + .001, .0145)], seg, FLAG, "plastic", x, y)
    for k in range(4):
        u = x - .03 + k * .02
        m.box((u - .005, y - hy - .0015, z + .046), (u + .005, y - hy, z + .052), SIGNAL, "glow")
    if m.far:
        return
    m.box((x - .015, y - hy + .035, z + h), (x + .015, y - hy + .05, z + h + .004), FLAG, "plastic")
    for u in (-.03, 0., .03):
        m.box((x + u - .008, y + hy - .001, z + .02), (x + u + .008, y + hy + .0005, z + .045), COPPER, "metal")
    if not m.hero:
        return
    m.tube([(x - .04, y - hy + .018, z + h), (x - .04, y - hy + .018, z + h + .014), (x + .04, y - hy + .018, z + h + .014),
            (x + .04, y - hy + .018, z + h)], .005, CHARCOAL, "rubber", 10)
    for k in range(5):
        v = y - hy + .07 + k * .025
        m.box((x - .035, v - .004, z + h), (x + .035, v + .004, z + h + .0008), DARK, "plastic")
    for sign in (-1., 1.):
        for k in range(6):
            v = y - hy + .06 + k * .022
            m.box((sign * hx + x - .001, v - .003, z + .045), (sign * hx + x + .001, v + .003, z + .062), CHARCOAL,
                  "rubber")


def battery_pack(m: Model, w: float, d: float, h: float) -> None:
    battery(m, 0., 0., 0.)


def swap_slots(m: Model) -> None:
    hx, hy, h = SWAP
    front = -hy
    holes = [(x - SWAP_SLOT[0] / 2, x + SWAP_SLOT[0] / 2, z, z + SWAP_SLOT[1]) for x, z in swap_positions()]
    wall_with_holes(m, -hx, hx, .08, h, front, front + .02, holes, GRAPHITE, "paint")
    for x, z in swap_positions():
        x0, x1, z1 = x - SWAP_SLOT[0] / 2, x + SWAP_SLOT[0] / 2, z + SWAP_SLOT[1]
        m.box((x0, front + .02, z - .01), (x1, front + .32, z), INTERIOR, "paint")
        m.box((x0, front + .32, z - .01), (x1, front + .33, z1 + .01), DARK, "paint")
        if not m.far:
            for a, b in ((x0 - .01, x0), (x1, x1 + .01)):
                m.box((a, front + .02, z - .01), (b, front + .32, z1 + .01), CHARCOAL, "paint")
            m.box((x0, front + .02, z1), (x1, front + .32, z1 + .01), CHARCOAL, "paint")
        battery(m, x, front + .03 + BATTERY[1] / 2, z)


def swap_positions() -> List[Flat]:
    return [(-.3 + c * .3, .42 + r * .26) for r in range(SWAP_ROWS) for c in range(3)]


def swap_body(m: Model) -> None:
    hx, hy, h = SWAP
    m.box((-hx - .02, -hy - .02, 0.), (hx + .02, hy + .02, .08), CHARCOAL, "paint", m.pick(.006, 0.))
    for sign in (-1., 1.):
        sheet(m, (sign * hx, -hy + .02, .08), (sign * (hx - .02), hy, h), WHITE, dents=2)
    sheet(m, (-hx + .02, hy - .02, .08), (hx - .02, hy, h), WHITE, dents=2)
    sheet(m, (-hx, -hy, h), (hx, hy, h + .02), WHITE, dents=0)
    swap_slots(m)
    m.box((-hx + .04, -hy - .014, .34), (hx - .04, -hy - .006, 1.8), RAIL_GLASS, "clear")
    for a, b in (((-hx + .03, .33), (hx - .03, .35)), ((-hx + .03, 1.79), (hx - .03, 1.81)),
                 ((-hx + .03, .33), (-hx + .05, 1.81)), ((hx - .05, .33), (hx - .03, 1.81))):
        m.box((a[0], -hy - .018, a[1]), (b[0], -hy - .004, b[1]), STAINLESS, "metal")
    m.box((hx - .09, -hy - .04, .9), (hx - .07, -hy - .018, 1.2), STAINLESS, "metal", m.pick(.004, 0.))
    m.box((-.25, -hy - .006, 1.86), (.25, -hy, 2.04), SCREEN, "glass")
    if m.far:
        return
    louvre(m, face((0., -hy, 0.), "-y"), -.4, .12, .4, .3, 4)
    screen = face((0., -hy - .006, 0.), "-y")
    icon_bolt(m, screen, -.14, 1.95, .12, COOL)
    for k in range(5):
        paint(m, screen, rect(-.02 + k * .045, 1.92, .01 + k * .045, 1.98), SIGNAL if k < 3 else SCREEN, "glow", .0008)


def swap_deck(m: Model) -> None:
    hx, hy = SWAP_DECK
    top = SWAP_LAND
    cuboid(m, (-SWAP[0] + .05, -SWAP[1] + .05, SWAP[2] + .02), (SWAP[0] - .05, SWAP[1] - .05, top - .03), GRAPHITE,
           "paint")
    landing_plate(m, (0., 0.), (hx, hy), top, rails=0)
    for sign in (-1., 1.):
        m.box((-hx + .06, sign * (hy - .05) - .012, top), (hx - .06, sign * (hy - .05) + .012, top + .03), CHARCOAL,
              "metal", m.pick(.004, 0.))
        m.box((sign * (hx - .05) - .012, -hy + .1, top), (sign * (hx - .05) + .012, hy - .1, top + .03), CHARCOAL,
              "metal", m.pick(.004, 0.))
        status(m, (-hx + .1, sign * hy, top - .025), (hx - .1, sign * (hy + .006), top - .008))
    if m.far:
        return
    deck = face((0., 0., top), "+z")
    for a, b in (((-.2, -.13), (.2, -.12)), ((-.2, .12), (.2, .13)), ((-.2, -.12), (-.19, .12)), ((.19, -.12), (.2, .12))):
        paint(m, deck, rect(a[0], a[1], b[0], b[1]), DARK, t=.0008)
    for x, y in ((-hx + .03, -hy + .03), (hx - .03, -hy + .03), (-hx + .03, hy - .03), (hx - .03, hy - .03)):
        lamp(m, (x, y, top), .015, WARM)


def swap_ladder(m: Model) -> None:
    y = SWAP_DECK[1] + .06
    for x in (-.2, .2):
        m.cylinder((x, y, SWAP_LAND / 2 + .05), "Z", .016, SWAP_LAND - .1, GALV, "galvanised", m.seg(12, 6))
        for z in (.4, 1.2, 1.9):
            m.box((x - .015, SWAP[1], z - .02), (x + .015, y, z + .02), GALV, "galvanised")
    if m.far:
        return
    for k in range(7):
        z = .3 + k * .26
        m.cylinder((0., y, z), "X", .012, .4, GALV, "galvanised", m.seg(12, 6))


def swap_cabinet(m: Model, w: float, d: float, h: float) -> None:
    swap_body(m)
    swap_deck(m)
    swap_ladder(m)
    hx, hy, top = SWAP[0], SWAP[1], SWAP[2]
    solid(m, (-hx - .02, -hy - .04, 0.), (hx + .02, hy + .02, top + .02))
    solid(m, (-SWAP_DECK[0], -SWAP_DECK[1], top), (SWAP_DECK[0], SWAP_DECK[1], SWAP_LAND + .03))
    solid(m, (-.24, hy, .1), (.24, SWAP_DECK[1] + .08, SWAP_LAND))


def solar_module(m: Model, u: float, v: float) -> None:
    hu, hv = SOLAR_MODULE[0] / 2 - .006, SOLAR_MODULE[1] / 2 - .006
    m.box((u - hu, v - hv, -.035), (u + hu, v + hv, 0.), FRAME, "metal", m.pick(.003, 0.))
    m.box((u - hu + .012, v - hv + .012, 0.), (u + hu - .012, v + hv - .012, .003), PANEL, "glass")
    if not m.hero:
        return
    for k in range(1, 6):
        x = u - hu + .012 + k * (2 * hu - .024) / 6
        m.box((x - .0012, v - hv + .012, .003), (x + .0012, v + hv - .012, .0036), FRAME, "metal")
    for k in range(1, 10):
        y = v - hv + .012 + k * (2 * hv - .024) / 10
        m.box((u - hu + .012, y - .0012, .003), (u + hu - .012, y + .0012, .0036), FRAME, "metal")


def solar_array(m: Model) -> None:
    cols, rows = SOLAR_GRID
    width, depth = cols * SOLAR_MODULE[0], rows * SOLAR_MODULE[1]
    for c in range(cols):
        for r in range(rows):
            solar_module(m, -width / 2 + (c + .5) * SOLAR_MODULE[0], -depth / 2 + (r + .5) * SOLAR_MODULE[1])
    for v in (-depth / 2 + .2, depth / 2 - .2):
        m.box((-width / 2, v - .03, -.095), (width / 2, v + .03, -.035), GALV, "galvanised")
    for x in (-SOLAR_POST_X, SOLAR_POST_X):
        m.box((x - .05, -depth / 2, -.2), (x + .05, depth / 2, -.095), GALV, "galvanised", m.pick(.003, 0.))


def solar_frame() -> Matrix:
    centre = Vector((0., SOLAR_CENTRE[0], SOLAR_CENTRE[1]))
    return Matrix.Translation(centre) @ Matrix.Rotation(SOLAR_TILT, 4, "X")


def solar_canopy(m: Model) -> None:
    pose = solar_frame()
    posed(m, pose, lambda: solar_array(m))
    for x in (-SOLAR_POST_X, SOLAR_POST_X):
        local_y = (SOLAR_POST_Y - SOLAR_CENTRE[0]) / math.cos(SOLAR_TILT)
        top = (pose @ Vector((x, local_y, -.2))).z
        m.box((x - .06, SOLAR_POST_Y - .06, 0.), (x + .06, SOLAR_POST_Y + .06, top), GALV, "galvanised",
              m.pick(.004, 0.))
        m.box((x - .14, SOLAR_POST_Y - .14, 0.), (x + .14, SOLAR_POST_Y + .14, .02), GALV, "galvanised")
        if m.far:
            continue
        brace_end = pose @ Vector((x, -.25, -.2))
        m.rod((x, SOLAR_POST_Y - .06, top - .7), brace_end, .022, GALV, "galvanised", m.seg(10, 6))
        for u in (-.09, .09):
            for v in (-.09, .09):
                m.bolt(Vector((x + u, SOLAR_POST_Y + v, .02)), Vector((0., 0., 1.)), STEEL, 1.2)


def solar_cabinet(m: Model) -> None:
    x0, x1, y0, y1, h = SOLAR_CABINET
    m.box((x0 - .03, y0 - .03, 0.), (x1 + .03, y1 + .03, .08), CONCRETE, "concrete", m.pick(.01, 0.))
    for sign, y in ((-1., y0), (1., y1)):
        sheet(m, (x0, y, .08), (x1, y - sign * .02, h), CABINET, dents=2)
    for x, inner in ((x0, x0 + .02), (x1, x1 - .02)):
        sheet(m, (x, y0 + .02, .08), (inner, y1 - .02, h), CABINET, dents=2)
    cuboid(m, (x0 - .03, y0 - .04, h), (x1 + .03, y1 + .03, h + .04), CHARCOAL, "paint", m.pick(.006, 0.))
    if m.far:
        return
    front = face((0., y0, 0.), "-y")
    louvre(m, front, x0 + .08, .2, x1 - .08, .4, 5)
    icon_bolt(m, front, (x0 + x1) / 2, .75, .16, GRAPHITE)
    m.box((x1 - .1, y0 - .02, .6), (x1 - .08, y0, .8), STAINLESS, "metal")
    post_x = SOLAR_POST_X - .07
    m.tube([(post_x, SOLAR_POST_Y - .07, 2.0), (post_x, SOLAR_POST_Y - .07, h + .1), (x1 - .05, SOLAR_POST_Y - .07, h + .1),
            (x1 - .05, (y0 + y1) / 2, h + .04)], .02, GRAPHITE, "rubber", m.seg(10, 6))


def solar_nest(m: Model) -> None:
    cy, half = SOLAR_NEST_Y, SOLAR_NEST_HALF
    m.box((-half - .06, cy - half - .06, 0.), (half + .06, cy + half + .06, .15), CONCRETE, "concrete", m.pick(.012, 0.))
    for sign in (-1., 1.):
        sheet(m, (-half, cy + sign * half, .15), (half, cy + sign * (half - .02), SOLAR_LAND - .05), WHITE, dents=2)
        sheet(m, (sign * half, cy - half + .02, .15), (sign * (half - .02), cy + half - .02, SOLAR_LAND - .05), WHITE,
              dents=2)
    loft(m, [(SOLAR_LAND - .1, half + .04, half + .04, .04), (SOLAR_LAND - .095, half + .04, half + .04, .04),
             (SOLAR_LAND - .05, half + .01, half + .01, .02)], m.seg(6, 2), TYRE, "rubber", 0., cy)
    cuboid(m, (-half - .01, cy - half - .01, SOLAR_LAND - .05), (half + .01, cy + half + .01, SOLAR_LAND - .03), GRAPHITE,
           "paint", m.pick(.004, 0.))
    landing_plate(m, (0., cy), (half - .01, half - .01), SOLAR_LAND)
    status(m, (-.3, cy - half - .012, SOLAR_LAND - .2), (.3, cy - half - .006, SOLAR_LAND - .17))
    status(m, (-.3, cy + half + .006, SOLAR_LAND - .2), (.3, cy + half + .012, SOLAR_LAND - .17))
    if m.far:
        return
    icon_drone(m, face((0., cy - half, 0.), "-y"), 0., .38, .2, GRAPHITE, WHITE)
    m.prism([(-.06, 0.), (.06, 0.), (.04, .03), (-.04, .03)], cy + half + .06, SOLAR_CABINET[2] - .03, TYRE, "rubber",
            axis="Y")


def solar_charger(m: Model, w: float, d: float, h: float) -> None:
    solar_canopy(m)
    solar_cabinet(m)
    solar_nest(m)
    x0, x1, y0, y1, ch = SOLAR_CABINET
    solid(m, (-SOLAR_NEST_HALF - .06, SOLAR_NEST_Y - SOLAR_NEST_HALF - .06, 0.),
          (SOLAR_NEST_HALF + .06, SOLAR_NEST_Y + SOLAR_NEST_HALF + .06, SOLAR_LAND + .01))
    solid(m, (x0 - .03, y0 - .04, 0.), (x1 + .03, y1 + .03, ch + .04))
    for x in (-SOLAR_POST_X, SOLAR_POST_X):
        solid(m, (x - .14, SOLAR_POST_Y - .14, 0.), (x + .14, SOLAR_POST_Y + .14, 2.4))
    solid(m, (-1.3, -.3, 2.2), (1.3, 1.4, 2.9))


def mast_base(m: Model) -> None:
    m.box((-.28, -.28, 0.), (.28, .28, .1), CONCRETE, "concrete", m.pick(.012, 0.))
    for sign in (-1., 1.):
        sheet(m, (-.2, sign * .16, .1), (.2, sign * .14, MAST_CABINET), CABINET, dents=2)
        sheet(m, (sign * .2, -.14, .1), (sign * .18, .14, MAST_CABINET), CABINET, dents=2)
    cuboid(m, (-.22, -.18, MAST_CABINET), (.22, .18, MAST_CABINET + .03), CHARCOAL, "paint", m.pick(.006, 0.))
    m.box((.12, -.175, .45), (.14, -.16, .62), STAINLESS, "metal")
    if m.far:
        return
    front = face((0., -.16, 0.), "-y")
    louvre(m, front, -.14, .16, .14, .32, 4)
    icon_bolt(m, front, 0., .78, .12, GRAPHITE)
    m.box((-.1, -.165, .88), (.1, -.16, .95), SCREEN, "glass")


def mast_pole(m: Model) -> None:
    z0, z1 = MAST_CABINET + .03, MAST_LAND - .2
    m.cylinder((0., 0., (z0 + z1) / 2), "Z", .09, z1 - z0, GRAPHITE, "paint", m.seg(48, 12), top=.065)
    m.cylinder((0., 0., z0 + .015), "Z", .14, .03, GRAPHITE, "metal", m.seg(48, 12), bevel=m.pick(.004, 0.))
    m.cylinder((0., 0., 1.6), "Z", .0905, .05, REFLECT, "paint", m.seg(48, 12), top=.0895)
    if m.far:
        return
    m.box((-.045, -.093, 1.25), (.045, -.08, 1.45), shade(GRAPHITE, 1.15), "paint", m.pick(.003, 0.))
    m.cylinder((.0, -.1075, 3.75), "Y", .016, .085, CHARCOAL, "metal", m.seg(12, 6))
    m.sphere((0., -.16, 3.75), .022, AMBER, "glow", m.seg(16, 8))
    if m.hero:
        for k in range(8):
            a = math.tau * k / 8
            m.bolt(Vector((.115 * math.cos(a), .115 * math.sin(a), z0 + .03)), Vector((0., 0., 1.)), STEEL, 1.)


def mast_head(m: Model) -> None:
    top, r = MAST_LAND, MAST_RADIUS
    m.cylinder((0., 0., top - .12), "Z", .065, .16, GRAPHITE, "paint", m.seg(48, 12), top=.26)
    m.cylinder((0., 0., top - .025), "Z", r, .05, NEST_DECK, "plastic", m.seg(96, 24), bevel=m.pick(.004, 0.))
    for r0, r1 in ((.1, .125), (.22, .245), (.34, .365)):
        m.ring(r0, r1, top, top + .0015, COPPER, "metal", m.seg(96, 24))
    m.ring(r - .002, r + .008, top - .045, top - .012, STATUS[0], "glow", m.seg(96, 24))
    if m.far:
        return
    stencil_ring(m, (0., 0.), .05, .07, top, OFF_WHITE)
    m.sphere((.2, 0., top - .07), .03, DARK, "glass", m.seg(20, 8), squash=.8)
    if m.hero:
        for k in range(12):
            a = math.tau * (k + .5) / 12
            m.screw(Vector(((r - .03) * math.cos(a), (r - .03) * math.sin(a), top)), Vector((0., 0., 1.)))


def mast_charger(m: Model, w: float, d: float, h: float) -> None:
    mast_base(m)
    mast_pole(m)
    mast_head(m)
    solid(m, (-.28, -.28, 0.), (.28, .28, MAST_CABINET + .03))
    solid(m, (-.1, -.1, MAST_CABINET), (.1, .1, MAST_LAND - .2))
    solid(m, (-MAST_RADIUS - .01, -MAST_RADIUS - .01, MAST_LAND - .2), (MAST_RADIUS + .01, MAST_RADIUS + .01,
                                                                        MAST_LAND + .01))


def kerb_body(m: Model) -> None:
    cx, hx, hy = -.04, .1, .13
    m.box((-.2, -.18, 0.), (.12, .18, .02), GALV, "galvanised", m.pick(.004, 0.))
    levels = [(.02, hx, hy, .04), (.98, hx, hy, .04), (1.01, hx - .008, hy - .008, .036), (1.04, hx - .03, hy - .03, .025)]
    loft(m, levels, m.seg(8, 3), CABINET, "paint", cx)
    loft(m, [(.9, hx + .003, hy + .003, .042), (.94, hx + .003, hy + .003, .042)], m.seg(8, 3), STATUS[0], "glow", cx)
    loft(m, [(.78, hx + .002, hy + .002, .041), (.82, hx + .002, hy + .002, .041)], m.seg(8, 3), REFLECT, "paint", cx)
    m.box((.06, -.14, .12), (.09, .14, .26), DARK, "plastic", m.pick(.004, 0.))
    for y0, y1 in DOCK_CONTACTS:
        cuboid(m, (.09, y0, .17), (KERB_FACE, y1, .21), COPPER, "metal", m.pick(.002, 0.))
    m.box((.06, -.12, .27), (.09, .12, .31), TYRE, "rubber", m.pick(.006, 0.))


def kerb_details(m: Model) -> None:
    m.box((.06, -.07, .56), (.066, .07, .7), SCREEN, "glass")
    icon_rover(m, face((.066, 0., 0.), "+x"), 0., .63, .1, COOL, SCREEN)
    louvre(m, face((-.14, 0., 0.), "-x"), -.08, .3, .08, .5, 4)
    if not m.hero:
        return
    for x in (-.17, .09):
        for y in (-.15, .15):
            m.bolt(Vector((x, y, .02)), Vector((0., 0., 1.)), STEEL, 1.)
    for z in (.4, .7):
        for y in (-.08, .08):
            m.screw(Vector((-.14, y, z)), Vector((-1., 0., 0.)))


def kerb_charger(m: Model, w: float, d: float, h: float) -> None:
    kerb_body(m)
    if not m.far:
        kerb_details(m)
    solid(m, (-.2, -.18, 0.), (KERB_FACE, .18, 1.04))


def winch_hook(m: Model, w: float, d: float, h: float) -> None:
    m.cylinder((0., 0., -.15), "Z", .003, .3, FLAG, "fabric", m.seg(10, 6))
    m.cylinder((0., 0., -.315), "Z", .007, .03, STAINLESS, "metal", m.seg(12, 6))
    m.cylinder((0., 0., -.34), "Z", .011, .02, STEEL, "metal", m.seg(16, 8))
    m.box((-.03, -.014, -.39), (.03, .014, -.35), GRAPHITE, "plastic", m.pick(.006, 0.))
    m.box((-.031, -.0145, -.375), (.031, .0145, -.365), REFLECT, "paint")
    m.box((-.036, -.006, -.425), (-.022, .006, -.39), STEEL, "metal")
    m.prism([(x, z - .425) for x, z in sector_points(HOOK_INNER, HOOK_OUTER, m.seg(16, 6))], -.006, .006, STEEL,
            "metal", axis="Y")
    m.sphere((HOOK_OUTER * math.cos(.35), 0., HOOK_OUTER * math.sin(.35) - .425), .007, STEEL, "metal", m.seg(10, 6))
    if m.far:
        return
    m.rod((HOOK_OUTER * math.cos(.35) - .004, 0., HOOK_OUTER * math.sin(.35) - .425), (.0, 0., -.392), .0025,
          STAINLESS, "metal", 6)
    if m.hero:
        for k in range(12):
            z = -.02 - k * .024
            m.ring(.003, .0042, z, z + .006, shade(FLAG, .8), "fabric", 8)


def sector_points(r_in: float, r_out: float, count: int) -> List[Flat]:
    start, stop = math.pi, 2 * math.pi + .35
    outer = [(r_out * math.cos(start + (stop - start) * k / count), r_out * math.sin(start + (stop - start) * k / count))
             for k in range(count + 1)]
    inner = [(r_in * math.cos(start + (stop - start) * k / count), r_in * math.sin(start + (stop - start) * k / count))
             for k in reversed(range(count + 1))]
    return outer + inner


def structure(name: str, size: Vec3, build: Callable[..., None], variant: str, dirt: float = .06,
              repeat: Optional[Dict[str, object]] = None) -> Spec:
    return Spec(name, "structure", "city", size, clipped(build), family=FAMILY, variant=variant, dirt=dirt,
                far_budget=900, repeat=repeat)


def loose(name: str, size: Vec3, build: Callable[..., None], variant: str) -> Spec:
    return Spec(name, "dressing", "city", size, build, family=FAMILY, variant=variant, dirt=0., solid=False,
                far_budget=900)


def dock(name: str, size: Vec3, build: Callable[..., None]) -> Spec:
    return Spec(name, "dock", "city", size, clipped(build), family=FAMILY, variant="charger", dirt=.05, far_budget=900)


def door_size(slot: Tuple[float, float]) -> Vec3:
    return 2 * LOCKER_OPENING - 2 * DOOR_GAP, DOOR_T, slot[1] - slot[0] - .02 - 2 * DOOR_GAP


SPECS = (
    structure("delivery_locker_column", (LOCKER_W, LOCKER_BACK - LOCKER_EAVE, LOCKER_H), locker_column, "rover_drop",
              repeat={"axis": "w", "pitch": LOCKER_W, "start": None, "end": "delivery_locker_end"}),
    structure("delivery_locker_end", (LOCKER_W, LOCKER_BACK - LOCKER_EAVE, LOCKER_H), locker_end, "rover_drop"),
    loose("delivery_locker_door_small", door_size(LOCKER_SLOTS[3]), locker_door, "moving_part"),
    loose("delivery_locker_door_medium", door_size(LOCKER_SLOTS[1]), locker_door, "moving_part"),
    loose("delivery_locker_door_large", door_size(LOCKER_SLOTS[0]), locker_door, "moving_part"),
    loose("delivery_carton_small", CARTON_SMALL, carton, "parcel"),
    loose("delivery_carton_medium", PARCEL, carton, "parcel"),
    loose("delivery_carton_large", CARTON_LARGE, carton, "parcel"),
    Spec("delivery_rover", "robot", "city", (2 * ROVER_HALF[0] + .04, 2 * ROVER_WHEEL_Y + ROVER_WHEEL_W, 1.62),
         clipped(rover), family=FAMILY, variant="vehicle", dirt=.04, far_budget=900),
    loose("delivery_rover_lid", (ROVER_LID[0] + .02, ROVER_LID[1], .06), rover_lid, "moving_part"),
    structure("delivery_rooftop_pad", (2 * PAD_HALF, 2 * PAD_HALF, PAD_DECK + 1.4), rooftop_pad, "drone_drop"),
    loose("delivery_pad_hatch", (HATCH, HATCH, .08), pad_hatch, "moving_part"),
    structure("delivery_pole_mailbox", (2 * MAILBOX_HEAD, 2 * MAILBOX_HEAD, MAILBOX_DECK + .18), pole_mailbox,
              "drone_drop"),
    structure("delivery_courtyard_mat", (MAT[1] - MAT[0] + 2 * BIN_HALF + .14, 2 * MAT[2], BIN_TOP), courtyard_mat,
              "drone_drop", dirt=.1),
    structure("delivery_balcony_shelf", (1.62, 2 * BALCONY_TRAY[1], BALCONY_FLOOR + .07), balcony_shelf, "drone_drop",
              dirt=.04),
    dock("delivery_rover_dock", (2 * DOCK_REACH, 2 * (DOCK_RAIL_Y + .1), DOCK_TOP + .025), rover_dock),
    dock("delivery_drone_nest", (1.64, 2 * NEST_HALF[1] + .08, NEST_PLATE + .72), drone_nest),
    dock("delivery_swap_cabinet", (2 * SWAP_DECK[0], 2 * SWAP_DECK[1] + .1, SWAP_LAND + .03), swap_cabinet),
    dock("delivery_solar_charger", (2.42, 2.7, 2.78), solar_charger),
    dock("delivery_mast_charger", (2 * MAST_RADIUS + .02, 2 * MAST_RADIUS + .02, MAST_LAND + .01), mast_charger),
    dock("delivery_kerb_charger", (.32, .36, 1.04), kerb_charger),
    loose("delivery_battery_pack", BATTERY, battery_pack, "battery"),
    dock("delivery_charge_deck", (CHARGE_DECK[1] - CHARGE_CABINET[0], 2 * CHARGE_DECK[2], CHARGE_CABINET_H + .04),
         charge_deck),
    loose("delivery_winch_hook", (.08, .03, .46), winch_hook, "drone_part"),
)
