from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Dict, List, Optional, Sequence, Tuple

import bmesh
from mathutils import Vector

from families.delivery import bridge, lathe, rounded, smoothed
from minimac_kit import Model, Side, sector

Section = Tuple[float, float, float, float, float]
Look = Tuple[str, str]
Flat = Tuple[float, float]

PAINT = "#ffffff"
GLASS = "#1d2f3d"
TYRE = "#1a2126"
SIDEWALL = "#262e33"
RIM = "#a9b2b7"
HUB = "#5b656b"
TRIM = "#1f262b"
LINER = "#101417"
HEAD = "#fff1c2"
TAIL = "#c32f1d"
AMBER = "#ff9e2c"
PLATE = "#d9d6c8"
CHROME = "#b5bdc1"
INK = "#1d2a33"
TAXI = "#f2b631"
CAB_SIGN = "#dedbd0"
CTA_BODY = "#d8dcd9"
CTA_BLUE = "#2a4b98"
CTA_RED = "#c3372b"
TRUCK_CAB = "#c8372b"
STEEL = "#6b767c"


@dataclass(frozen=True)
class Wheels:
    axles: Tuple[float, ...]
    radius: float
    width: float
    half: float
    body: float


def corner(m: Model) -> int:
    return 1 if m.far else m.seg(6, 3)


def ring_x(piece: bmesh.types.BMesh, section: Section, seg: int) -> list:
    x, hy, z0, z1, r = section
    return [piece.verts.new((x, u, v)) for u, v in rounded(hy, (z1 - z0) / 2, r, seg, 0., (z0 + z1) / 2)]


def shell(m: Model, sections: Sequence[Section], color: str, part: str,
          looks: Optional[Dict[int, Look]] = None) -> None:
    piece = bmesh.new()
    rings = [ring_x(piece, s, corner(m)) for s in sections]
    painted: Dict[bmesh.types.BMFace, Look] = {}
    for index, (low, high) in enumerate(zip(rings, rings[1:])):
        band = bridge(piece, low, high)
        if looks is not None and index in looks:
            painted.update({face: looks[index] for face in band})
    piece.faces.new(rings[0])
    piece.faces.new(rings[-1])
    start = len(m.bm.faces)
    m.merge(piece, color, part, [], painted)
    smoothed(m, start)


def along(a: Flat, b: Flat, t: float) -> Flat:
    return a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t


def pane(m: Model, top: Flat, low: Flat, half: float, color: str, part: str, thick: float = .012) -> None:
    dx, dz = low[0] - top[0], low[1] - top[1]
    length = math.hypot(dx, dz)
    nx, nz = -dz / length, dx / length
    a = (top[0] + nx * .002, top[1] + nz * .002)
    b = (low[0] + nx * .002, low[1] + nz * .002)
    points = [a, b, (b[0] + nx * thick, b[1] + nz * thick), (a[0] + nx * thick, a[1] + nz * thick)]
    m.prism(points, -half, half, color, part, axis="Y")


def side_box(m: Model, x0: float, x1: float, z0: float, z1: float, y: float, out: float, color: str,
             part: str) -> None:
    for side in (-1., 1.):
        y0, y1 = sorted((side * y, side * (y + out)))
        m.box((min(x0, x1), y0, min(z0, z1)), (max(x0, x1), y1, max(z0, z1)), color, part)


def tyre_profile(radius: float, width: float, inner: float) -> List[Flat]:
    h = width / 2
    shoulder = min(.035, radius * .1)
    return [(inner, -h), (radius - shoulder, -h), (radius, -h + shoulder), (radius, h - shoulder),
            (radius - shoulder, h), (inner, h)]


def wheel(m: Model, x: float, side: float, w: Wheels) -> None:
    y = side * (w.half - w.width / 2)
    centre = (x, y, w.radius)
    axis = (0., side, 0.)
    lathe(m, centre, axis, tyre_profile(w.radius, w.width, w.radius * .64), m.seg(32, 16), TYRE, "rubber")
    face = w.width / 2 - .012
    dish = [(w.radius * .64, face), (w.radius * .6, face + .004), (w.radius * .26, face - .02),
            (w.radius * .18, face - .01), (0., face - .006)]
    lathe(m, centre, axis, dish, m.seg(24, 10), RIM, "metal")
    lathe(m, centre, axis, [(w.radius * .64, -w.width / 2 + .01), (0., -w.width / 2 + .01)], m.seg(24, 10),
          SIDEWALL, "rubber")
    if m.hero:
        spokes(m, x, y + side * (face - .012), w.radius, side)


def spokes(m: Model, x: float, y: float, radius: float, side: float) -> None:
    for k in range(5):
        a = math.tau * k / 5 + .3
        inner = Vector((x + radius * .2 * math.cos(a), y, radius + radius * .2 * math.sin(a)))
        outer = Vector((x + radius * .58 * math.cos(a), y + side * .006, radius + radius * .58 * math.sin(a)))
        m.rod(inner, outer, radius * .045, RIM, "metal", 6)
        m.bolt(Vector((x + radius * .13 * math.cos(a + .6), y + side * .004, radius + radius * .13 * math.sin(a + .6))),
               Vector((0., side, 0.)), HUB, .9)


def arch(m: Model, x: float, w: Wheels, body: str) -> None:
    if m.far:
        return
    seg = m.seg(14, 8)
    liner = sector(w.radius * .72, w.radius + .06, 0., math.pi, seg)
    lip = sector(w.radius + .045, w.radius + .085, -.12, math.pi + .12, seg)
    for side in (-1., 1.):
        y0, y1 = sorted((side * (w.body - .004), side * (w.body + .003)))
        m.prism([(x + u, w.radius + v) for u, v in liner], y0, y1, LINER, "rubber", axis="Y")
        f0, f1 = sorted((side * (w.body - .01), side * (w.body + .022)))
        m.prism([(x + u, w.radius + v) for u, v in lip], f0, f1, body, "paint", axis="Y")


def wheelset(m: Model, w: Wheels, body: str, arches: int = 99) -> None:
    if m.far:
        for x in w.axles:
            m.cylinder((x, 0., w.radius), "Y", w.radius, 2 * w.half, TYRE, "rubber", 6)
        return
    for k, x in enumerate(w.axles):
        if k < arches:
            arch(m, x, w, body)
        for side in (-1., 1.):
            wheel(m, x, side, w)


def between_arches(w: Wheels) -> Tuple[float, float]:
    reach = w.radius + .1
    return min(w.axles) + reach, max(w.axles) - reach


def lamp_pair(m: Model, x0: float, x1: float, y0: float, y1: float, z0: float, z1: float, color: str) -> None:
    for side in (-1., 1.):
        a, b = sorted((side * y0, side * y1))
        m.box((min(x0, x1), a, z0), (max(x0, x1), b, z1), color, "glass", m.pick(.006, 0.))


def plate(m: Model, x: float, z: float, facing: float) -> None:
    m.box((x - .012 if facing > 0 else x - .002, -.16, z), (x + .002 if facing > 0 else x + .012, .16, z + .1),
          PLATE, "plastic")


def mirrors(m: Model, x: float, y: float, z: float, reach: float, body: str) -> None:
    for side in (-1., 1.):
        a, b = sorted((side * y, side * (y + reach)))
        if not m.far:
            m.box((x - .03, a, z), (x + .03, b, z + .035), TRIM, "plastic")
        c, d = sorted((side * (y + reach * .55), side * (y + reach)))
        m.box((x - .06, c, z - .02), (x + .04, d, z + .1), body, "paint", m.pick(.012, 0.))


def seams(m: Model, xs: Sequence[float], y: float, z0: float, z1: float) -> None:
    if m.far:
        return
    for x in xs:
        side_box(m, x - .003, x + .003, z0, z1, y - .001, .003, TRIM, "plastic")


def handles(m: Model, xs: Sequence[float], y: float, z: float) -> None:
    if m.far:
        return
    for x in xs:
        side_box(m, x - .1, x, z, z + .03, y - .002, .012, CHROME, "metal")


@dataclass(frozen=True)
class Car:
    a: float
    nose: float
    hy: float
    cabin: float
    belt: float
    roof: float
    cowl: float
    roof_front: float
    roof_rear: float
    deck_x: float
    deck: float
    hood: float
    pillars: Tuple[float, ...]
    quarter: float
    door_end: float
    spoiler: bool
    wheels: Wheels


def car_body(m: Model, c: Car, body: str) -> None:
    a, hy = c.a, c.hy
    sections = [(-a, hy - .08, .33, c.deck - .06, .1), (-a + .07, hy - .02, .28, c.deck, .13),
                (c.cowl, hy, .25, c.belt, .13), (c.nose - .26, hy - .02, .27, c.hood + .04, .12),
                (c.nose - .06, hy - .07, .3, c.hood - .01, .1), (c.nose, hy - .12, .34, c.hood - .08, .08)]
    shell(m, [sections[i] for i in (0, 2, 3, 5)] if m.far else sections, body, "paint")


def windscreen_edge(c: Car) -> Tuple[Flat, Flat]:
    return (c.cowl, c.belt), (c.roof_front + .05, c.roof - .012)


def backlight_edge(c: Car) -> Tuple[Flat, Flat]:
    return (c.deck_x, c.belt), (c.roof_rear - .05, c.roof - .012)


def cabin_outline(c: Car) -> List[Flat]:
    front_low, front_top = windscreen_edge(c)
    rear_low, rear_top = backlight_edge(c)
    return [rear_low, front_low, front_top, (c.roof_front - .04, c.roof), (c.roof_rear + .04, c.roof), rear_top]


def edge_x(edge: Tuple[Flat, Flat], z: float) -> float:
    (x0, z0), (x1, z1) = edge
    return x0 + (x1 - x0) * (z - z0) / (z1 - z0)


def side_windows(c: Car, far: bool) -> List[List[Flat]]:
    low, high = c.belt + .035, c.roof - .055
    front = [(edge_x(windscreen_edge(c), low) - .075, low), (edge_x(windscreen_edge(c), high) - .065, high)]
    rear = [(edge_x(backlight_edge(c), high) + .075 + c.quarter, high),
            (edge_x(backlight_edge(c), low) + .1 + c.quarter, low)]
    if far:
        return [front + rear]
    windows = []
    ahead = front
    for x in c.pillars:
        windows.append([(x + .045, low)] + ahead + [(x + .045, high)])
        ahead = [(x - .045, low), (x - .045, high)]
    windows.append(ahead + rear)
    return windows


def car_glass(m: Model, c: Car, body: str) -> None:
    m.prism(cabin_outline(c), -c.cabin, c.cabin, body, "paint", axis="Y", bevel=m.pick(.035, .025))
    inset = c.cabin - .075
    windscreen_low, windscreen_top = windscreen_edge(c)
    pane(m, along(windscreen_top, windscreen_low, .04), along(windscreen_top, windscreen_low, .95), inset, GLASS,
         "glass")
    rear_low, rear_top = backlight_edge(c)
    pane(m, along(rear_low, rear_top, .05), along(rear_low, rear_top, .96), inset - .02, GLASS, "glass")
    for outline in side_windows(c, m.far):
        for side in (-1., 1.):
            y0, y1 = sorted((side * (c.cabin - .002), side * (c.cabin + .006)))
            m.prism(outline, y0, y1, GLASS, "glass", axis="Y")
    if m.far:
        return
    side_box(m, c.deck_x + .05, c.cowl - .05, c.belt - .005, c.belt + .025, c.cabin - .004, .012, TRIM, "plastic")


def car_nose(m: Model, c: Car) -> None:
    front, hy = c.nose, c.hy
    face = c.hood - .08
    lamp_pair(m, front - .05, front + .006, .48, hy - .16, face - .16, face - .05, HEAD)
    m.box((front - .12, -(hy - .07), .27), (front + .03, hy - .07, .41), TRIM, "plastic", m.pick(.012, 0.))
    if m.far:
        return
    m.box((front - .04, -.3, .5), (front + .005, .3, face - .1), TRIM, "plastic", m.pick(.008, 0.))
    plate(m, front + .032, .29, 1.)
    lamp_pair(m, front - .1, front + .02, .42, hy - .2, .3, .36, AMBER)


def car_tail(m: Model, c: Car) -> None:
    back, hy = -c.a, c.hy
    top = c.deck - .06
    lamp_pair(m, back - .006, back + .05, .46, hy - .13, top - .2, top - .06, TAIL)
    m.box((back - .03, -(hy - .07), .27), (back + .12, hy - .07, .41), TRIM, "plastic", m.pick(.012, 0.))
    if m.far:
        return
    plate(m, back - .002, top - .38, -1.)


def car_sides(m: Model, c: Car, body: str) -> None:
    hy = c.hy
    mirrors(m, c.cowl - .1, c.cabin + .01, c.belt + .03, hy - c.cabin + .07, body)
    if c.spoiler:
        m.box((c.roof_rear - .06, -(c.cabin - .08), c.roof - .02), (c.roof_rear + .06, c.cabin - .08, c.roof + .012),
              body, "paint", m.pick(.01, 0.))
    if m.far:
        return
    low, high = between_arches(c.wheels)
    side_box(m, low, high, .26, .33, hy - .03, .035, TRIM, "plastic")
    doors = (c.cowl - .04, c.pillars[0], c.door_end)
    seams(m, doors, hy, .36, c.belt - .02)
    handles(m, (c.pillars[0] + .22, c.door_end + .22), hy, c.belt - .1)


def car(m: Model, c: Car, body: str) -> None:
    car_body(m, c, body)
    car_glass(m, c, body)
    car_nose(m, c)
    car_tail(m, c)
    car_sides(m, c, body)
    wheelset(m, c.wheels, body)


TAXI_CAR = Car(a=2.3, nose=2.3, hy=.875, cabin=.78, belt=.98, roof=1.4, cowl=1.18, roof_front=.42, roof_rear=-.98,
               deck_x=-1.56, deck=.99, hood=.88, pillars=(-.24,), quarter=0., door_end=-1.3, spoiler=False,
               wheels=Wheels((1.32, -1.38), .33, .22, .925, .875))
HATCH_CAR = Car(a=2.2, nose=2.2, hy=.9, cabin=.8, belt=.97, roof=1.46, cowl=1.3, roof_front=.48, roof_rear=-1.72,
                deck_x=-2.1, deck=1.0, hood=.86, pillars=(-.2,), quarter=.42, door_end=-1.4, spoiler=True,
                wheels=Wheels((1.43, -1.43), .32, .21, .95, .9))


def checker(m: Model, c: Car) -> None:
    if m.far:
        return
    hy = c.hy
    x0, x1 = between_arches(c.wheels)
    count = 16 if m.hero else 8
    step = (x1 - x0) / count
    for row, z in enumerate((.64, .68)):
        for k in range(count):
            color = INK if (k + row) % 2 else CAB_SIGN
            side_box(m, x0 + k * step, x0 + (k + 1) * step, z, z + .04, hy - .002, .004, color, "paint")


def roof_sign(m: Model, c: Car) -> None:
    z = c.roof
    m.box((-.5, -.06, z - .01), (-.42, .06, z + .03), TRIM, "plastic")
    m.box((-.68, -.34, z + .02), (-.22, .34, z + .15), CAB_SIGN, "plastic", m.pick(.03, 0.))
    if m.far:
        return
    size = .055
    width = 4 * size * .85 - size * .3
    for side in (-1., 1.):
        y0, y1 = sorted((side * .336, side * .346))
        m.box((-.64, y0, z + .045), (-.26, y1, z + .125), TAIL, "glass")
        panel = Side(Vector((-.45, side * .347, 0.)), Vector((-side, 0., 0.)), Vector((0., 0., 1.)),
                     Vector((0., side, 0.)), 1.)
        m.digits(panel, -width / 2, z + .058, "4207", size, 0., CAB_SIGN)


def medallion(m: Model, c: Car) -> None:
    if m.far:
        return
    size = .09
    for side in (-1., 1.):
        panel = Side(Vector((-1.86, side * (c.hy + .002), 0.)), Vector((-side, 0., 0.)), Vector((0., 0., 1.)),
                     Vector((0., side, 0.)), 1.)
        m.digits(panel, -.14, .74, "4207", size, 0., INK)


def taxi(m: Model, w: float, d: float, h: float) -> None:
    c = TAXI_CAR
    car(m, c, TAXI)
    checker(m, c)
    medallion(m, c)
    roof_sign(m, c)


def hatchback(m: Model, w: float, d: float, h: float) -> None:
    car(m, HATCH_CAR, PAINT)


VAN_WHEELS = Wheels((1.95, -1.8), .36, .24, 1.0, .955)


def van(m: Model, w: float, d: float, h: float) -> None:
    a, hy = 2.8, .955
    shell(m, [(-a, hy - .05, .42, 2.36, .1), (-a + .04, hy, .38, 2.44, .14), (a - 1.12, hy, .38, 2.44, .14),
              (a - .5, hy - .02, .38, 1.3, .14), (a - .1, hy - .06, .4, 1.04, .12), (a, hy - .14, .44, .9, .1)],
          PAINT, "paint")
    top, low = (a - 1.12, 2.44), (a - .5, 1.3)
    pane(m, along(top, low, .06), along(top, low, .94), hy - .16, GLASS, "glass")
    van_sides(m, a, hy)
    van_front(m, a, hy)
    van_rear(m, a, hy)
    wheelset(m, VAN_WHEELS, PAINT)


def van_sides(m: Model, a: float, hy: float) -> None:
    side_box(m, a - 1.08, a - .56, 1.12, 1.95, hy - .004, .012, GLASS, "glass")
    mirrors(m, a - .62, hy - .02, 1.5, .2, PAINT)
    if m.far:
        return
    side_box(m, -a + .5, a - 1.25, .4, .48, hy - .02, .03, TRIM, "plastic")
    seams(m, (a - 1.14, -.2, -1.3), hy, .5, 2.3)
    seams(m, (a - .52,), hy, .5, 1.22)
    side_box(m, -1.3, -.2, 2.22, 2.25, hy - .001, .004, TRIM, "plastic")
    handles(m, (a - 1.2, -.3), hy, 1.1)


def van_front(m: Model, a: float, hy: float) -> None:
    lamp_pair(m, a - .12, a + .012, .5, hy - .2, .72, .84, HEAD)
    m.box((a - .06, -.3, .58), (a + .006, .3, .82), TRIM, "plastic", m.pick(.01, 0.))
    m.box((a - .1, -(hy - .06), .3), (a + .05, hy - .06, .5), TRIM, "plastic", m.pick(.015, 0.))
    if not m.far:
        plate(m, a + .05, .34, 1.)


def van_rear(m: Model, a: float, hy: float) -> None:
    lamp_pair(m, -a - .008, -a + .05, hy - .16, hy - .05, .6, 1.2, TAIL)
    m.box((-a - .05, -(hy - .06), .3), (-a + .06, hy - .06, .46), TRIM, "plastic", m.pick(.012, 0.))
    if m.far:
        return
    m.box((-a - .008, -.004, .5), (-a + .01, .004, 2.3), TRIM, "plastic")
    m.box((-a - .008, -.6, 1.55), (-a + .01, .6, 2.15), GLASS, "glass")
    m.box((-a - .008, -.006, 1.5), (-a + .012, .006, 2.2), PAINT, "paint")
    plate(m, -a - .05, .5, -1.)


TRUCK_WHEELS = Wheels((2.95, -2.6, -1.65), .45, .28, 1.225, 1.18)


def truck(m: Model, w: float, d: float, h: float) -> None:
    a, b = 3.9, 1.225
    split = a - 1.95
    truck_cab(m, a, split)
    truck_box(m, a, b, split)
    truck_chassis(m, a, split)
    wheelset(m, TRUCK_WHEELS, TRUCK_CAB, arches=1)


def truck_cab(m: Model, a: float, split: float) -> None:
    hy = 1.18
    shell(m, [(split + .05, hy - .04, .62, 2.82, .14), (split + .12, hy, .6, 2.88, .16), (a - .12, hy, .6, 2.88, .16),
              (a, hy - .06, .64, 2.76, .14)], TRUCK_CAB, "paint")
    m.box((a - .02, -(hy - .12), 1.72), (a + .012, hy - .12, 2.62), GLASS, "glass", m.pick(.02, 0.))
    side_box(m, split + .3, a - .35, 1.7, 2.58, hy - .004, .012, GLASS, "glass")
    lamp_pair(m, a - .04, a + .012, .62, hy - .1, .7, .84, HEAD)
    m.box((a - .02, -.5, .94), (a + .014, .5, 1.5), TRIM, "plastic", m.pick(.015, 0.))
    m.box((a - .08, -(hy - .02), .5), (a + .08, hy - .02, .7), STEEL, "metal", m.pick(.015, 0.))
    mirrors(m, a - .3, hy - .02, 2.0, .22, TRUCK_CAB)
    if m.far:
        return
    m.box((a - .02, -.3, .72), (a + .014, .3, .9), TRIM, "plastic", m.pick(.01, 0.))
    for z in (.82, 1.0, 1.18, 1.36):
        m.box((a + .01, -.46, z), (a + .02, .46, z + .06), STEEL, "metal")
    seams(m, (split + .35, a - .32), hy, .9, 2.6)
    handles(m, (a - .45,), hy, 1.55)
    plate(m, a + .08, .36, 1.)


def truck_box(m: Model, a: float, b: float, split: float) -> None:
    shell(m, [(-a, b - .01, .96, 3.38, .04), (split - .12, b - .01, .96, 3.38, .04)], PAINT, "paint")
    lamp_pair(m, -a - .01, -a + .02, .7, b - .08, .72, .9, TAIL)
    m.box((-a - .06, -(b - .1), .62), (-a + .1, b - .1, .74), STEEL, "metal")
    if m.far:
        return
    for x in (-a + .02, split - .14):
        side_box(m, x, x + .08, .96, 3.38, b - .012, .016, CHROME, "metal")
    side_box(m, -a + .3, split - .3, .98, 1.04, b - .012, .014, CHROME, "metal")
    for k in range(8 if m.hero else 4):
        z = 1.1 + k * (2.1 / (8 if m.hero else 4))
        m.box((-a - .014, -(b - .12), z), (-a + .002, b - .12, z + .03), "#c9ccc8", "paint")
    m.box((-a - .016, -.03, 1.0), (-a + .002, .03, 1.3), TRIM, "metal")


def truck_chassis(m: Model, a: float, split: float) -> None:
    side_box(m, -a + .2, split, .62, .96, .45, .12, TRIM, "metal")
    if m.far:
        return
    side_box(m, -1.3, -.35, .62, .9, 1.0, .1, CHROME, "metal")
    for side in (-1., 1.):
        m.cylinder((.95, side * 1.0, .82), "X", .2, .9, CHROME, "metal", m.seg(16, 8))
        y0, y1 = sorted((side * .95, side * 1.2))
        m.box((-3.22, y0, .22), (-3.17, y1, .8), TRIM, "rubber")


BUS_WHEELS = Wheels((3.5, -2.9), .5, .3, 1.275, 1.235)


def bus(m: Model, w: float, d: float, h: float) -> None:
    a, hy = 6., 1.235
    shell(m, [(-a, hy - .05, .38, 2.98, .14), (-a + .06, hy, .34, 3.04, .18), (a - .1, hy, .34, 3.04, .18),
              (a, hy - .06, .4, 2.94, .14)], CTA_BODY, "paint")
    bus_windows(m, a, hy)
    bus_livery(m, a, hy)
    bus_front(m, a, hy)
    bus_rear(m, a, hy)
    bus_roof(m)
    bus_doors(m, a, hy)
    wheelset(m, BUS_WHEELS, CTA_BODY)


def bus_windows(m: Model, a: float, hy: float) -> None:
    side_box(m, -a + .5, a - 1.95, 1.32, 2.56, hy - .004, .012, GLASS, "glass")
    m.box((a - 1.85, hy - .004, 1.32), (a - .15, hy + .008, 2.56), GLASS, "glass")
    if m.far:
        return
    pitch = (2 * a - 2.15) / 8
    for k in range(9):
        x = -a + .5 + k * pitch
        side_box(m, x - .035, x + .035, 1.32, 2.56, hy + .004, .006, TRIM, "plastic")
    side_box(m, -a + .5, a - .1, 1.9, 1.93, hy + .004, .006, TRIM, "plastic")


def bus_livery(m: Model, a: float, hy: float) -> None:
    side_box(m, -a + .1, a - .1, 1.0, 1.16, hy - .002, .006, CTA_BLUE, "paint")
    if m.far:
        return
    side_box(m, -a + .1, a - .1, .92, .98, hy - .002, .006, CTA_RED, "paint")
    side_box(m, -a + .2, a - .2, .36, .5, hy - .03, .04, TRIM, "plastic")
    for side in (-1., 1.):
        panel = Side(Vector((0., side * (hy + .005), 0.)), Vector((-side, 0., 0.)), Vector((0., 0., 1.)),
                     Vector((0., side, 0.)), 1.)
        m.digits(panel, -2.2, 1.4, "1837", .2, 0., INK)


def bus_front(m: Model, a: float, hy: float) -> None:
    m.box((a - .03, -(hy - .1), .96), (a + .014, hy - .1, 2.62), GLASS, "glass", m.pick(.02, 0.))
    m.box((a - .04, -(hy - .12), 2.66), (a + .016, hy - .12, 2.94), TRIM, "plastic", m.pick(.01, 0.))
    m.box((a - .01, -.95, 2.7), (a + .022, .95, 2.9), AMBER, "glow")
    lamp_pair(m, a - .03, a + .014, .7, hy - .12, .58, .78, HEAD)
    m.box((a - .08, -(hy - .04), .3), (a + .06, hy - .04, .52), TRIM, "plastic", m.pick(.02, 0.))
    for side in (-1., 1.):
        c, d = sorted((side * (hy + .1), side * (hy + .2)))
        m.box((a - .27, c, 2.2), (a - .18, d, 2.62), TRIM, "plastic", m.pick(.012, 0.))
        if not m.far:
            y0, y1 = sorted((side * (hy - .05), side * (hy + .18)))
            m.box((a - .25, y0, 2.62), (a - .2, y1, 2.66), TRIM, "metal")
    if m.far:
        return
    board = Side(Vector((a + .023, 0., 0.)), Vector((0., 1., 0.)), Vector((0., 0., 1.)), Vector((1., 0., 0.)), 1.)
    m.digits(board, -.13, 2.73, "66", .14, 0., INK)
    plate(m, a + .06, .53, 1.)


def bus_rear(m: Model, a: float, hy: float) -> None:
    lamp_pair(m, -a - .012, -a + .02, hy - .2, hy - .08, .62, 1.3, TAIL)
    m.box((-a - .06, -(hy - .04), .3), (-a + .06, hy - .04, .5), TRIM, "plastic", m.pick(.02, 0.))
    if m.far:
        return
    m.box((-a - .012, -.8, 1.9), (-a + .01, .8, 2.5), GLASS, "glass")
    for k in range(6 if m.hero else 3):
        z = .62 + k * (.6 / (6 if m.hero else 3))
        m.box((-a - .014, -.8, z), (-a + .004, .8, z + .04), TRIM, "metal")
    plate(m, -a - .06, .55, -1.)


def bus_roof(m: Model) -> None:
    shell(m, [(-1.9, .74, 3.0, 3.1, .06), (.8, .74, 3.0, 3.1, .06)], "#c2c8cb", "metal")
    if m.far:
        return
    m.box((-5.3, -.55, 3.0), (-4.2, .55, 3.08), "#aab3b7", "metal", m.pick(.02, 0.))
    for k in range(4 if m.hero else 0):
        m.cylinder((-1.7 + k * .7, 0., 3.102), "Z", .2, .01, "#30383d", "metal", 16)


def bus_doors(m: Model, a: float, hy: float) -> None:
    for x in (a - 1.3, -.4):
        y0, y1 = sorted((-(hy - .02), -(hy + .012)))
        m.box((x - .56, y0, .4), (x + .56, y1, 2.56), TRIM, "plastic")
        if m.far:
            continue
        for leaf in (-1., 1.):
            c0 = x + leaf * .02 if leaf > 0 else x - .53
            c1 = x + .53 if leaf > 0 else x - .02
            m.box((c0, -(hy + .02), .5), (c1, -(hy + .012), 2.48), GLASS, "glass")
            m.box((c0, -(hy + .024), 1.38), (c1, -(hy + .012), 1.44), TRIM, "plastic")
