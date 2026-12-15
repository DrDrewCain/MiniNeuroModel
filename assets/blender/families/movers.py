from __future__ import annotations

from math import cos, sin, tau
from typing import Callable

from minimac_kit import Model, Spec, shade

SHELL = "#fbfbf8"
GLASS = "#22384a"
TYRE = "#1b2329"
HUB = "#b4bec3"
HEAD = "#fff1c2"
TAIL = "#d8432a"
INK = "#1d2a33"
STEEL = "#5d6b74"
SKIN = "#c4946e"
NAVY = "#24406e"
AMBER = "#ffae48"


def box(m: Model, a: tuple[float, float, float], b: tuple[float, float, float], color: str, part: str,
        bevel: float = 0.) -> None:
    lo = (min(a[0], b[0]), min(a[1], b[1]), min(a[2], b[2]))
    hi = (max(a[0], b[0]), max(a[1], b[1]), max(a[2], b[2]))
    m.box(lo, hi, color, part, bevel)


def wheels(m: Model, xs: tuple[float, ...], half: float, radius: float, width: float) -> None:
    for x in xs:
        for side in (-1., 1.):
            m.cylinder((x, side * (half - width / 2), radius), "Y", radius, width, TYRE, "rubber", m.seg(18, 8))
            if m.hero:
                m.cylinder((x, side * (half + .004), radius), "Y", radius * .56, .012, HUB, "metal", 12)


def lamps(m: Model, a: float, b: float, z: float, size: float) -> None:
    for side in (-1., 1.):
        y = side * (b - size * 1.6)
        box(m, (a - .02, y - size, z), (a + .012, y + size, z + size * .9), HEAD, "glass")
        box(m, (-a + .02, y - size, z), (-a - .012, y + size, z + size * .9), TAIL, "glass")


def mirrors(m: Model, x: float, b: float, z: float) -> None:
    for side in (-1., 1.):
        box(m, (x - .05, side * b, z), (x + .05, side * (b + .16), z + .12), INK, "plastic", .01)


def taxi(m: Model, w: float, d: float, h: float) -> None:
    a, b = w / 2, d / 2
    body = "#f2b631"
    box(m, (-a, -b + .03, .27), (a, b - .03, .86), body, "paint", .13)
    box(m, (-a * .6, -b + .1, .8), (a * .42, b - .1, 1.32), GLASS, "glass", .12)
    box(m, (-a * .52, -b + .14, 1.29), (a * .34, b - .14, 1.4), body, "paint", .05)
    box(m, (-.34, -.3, 1.4), (.14, .3, 1.55), "#e1ded4", "plastic", .03)
    box(m, (-.3, -.31, 1.44), (.1, .31, 1.5), "#d8432a", "glass")
    for side in (-1., 1.) if m.hero else ():
        y = side * (b - .03)
        for k in range(12):
            x0 = -a * .82 + k * a * .14
            box(m, (x0, y, .56 + (k % 2) * .05), (x0 + a * .07, y + side * .012, .61 + (k % 2) * .05),
                INK if k % 2 else "#e1ded4", "paint")
        box(m, (-.1, y, .84), (-.04, y + side * .01, 1.3), body, "paint")
    wheels(m, (a - .98, -a + .92), b, .33, .22)
    lamps(m, a, b, .6, .13)
    mirrors(m, a * .38, b, .92)


def bus(m: Model, w: float, d: float, h: float) -> None:
    a, b = w / 2, d / 2
    box(m, (-a, -b, .34), (a, b, h - .22), SHELL, "paint", .16)
    box(m, (-a + .5, -b - .012, 1.42), (a - .4, b + .012, 2.42), GLASS, "glass", .02)
    box(m, (a - .03, -b + .12, .95), (a + .014, b - .12, 2.6), GLASS, "glass")
    box(m, (-a - .014, -b + .2, 1.6), (-a + .03, b - .2, 2.4), GLASS, "glass")
    box(m, (-a + .02, -b - .016, 1.06), (a - .02, b + .016, 1.24), NAVY, "paint")
    box(m, (-a + .02, -b - .018, .94), (a - .02, b + .018, 1.0), "#c8372b", "paint")
    for x in (a - 1.3, -.4):
        box(m, (x - .55, -b - .02, .4), (x + .55, -b + .03, 2.42), "#1a2a34", "glass")
    box(m, (-a + .3, -b + .12, h - .22), (a - .3, b - .12, h - .17), "#dcdcd6", "paint")
    box(m, (-1.9, -.8, h - .17), (.7, .8, h), "#c5cbce", "metal", .06)
    box(m, (-a + .5, -.55, h - .17), (-a + 1.5, .55, h - .06), "#aab3b7", "metal", .03)
    for k in range(4 if m.hero else 0):
        x = -1.75 + k * .62
        m.cylinder((x, 0., h + .002), "Z", .2, .01, "#30383d", "metal", 16)
    box(m, (a - .04, -.72, 2.62), (a + .01, .72, 2.86), "#16191b", "plastic")
    box(m, (a - .005, -.6, 2.67), (a + .016, .6, 2.8), AMBER, "glow")
    for x in range(int(-a + 1), int(a - 1)) if m.hero else ():
        for side in (-1., 1.):
            box(m, (x - .02, side * (b + .006), 1.42), (x + .02, side * (b + .02), 2.42), "#3b4850", "metal")
    wheels(m, (a - 2.5, -a + 3.1), b, .5, .3)
    lamps(m, a, b, .62, .16)
    mirrors(m, a - .2, b, 2.1)


def van(m: Model, w: float, d: float, h: float) -> None:
    a, b = w / 2, d / 2
    cab = a - 1.45
    box(m, (-a, -b, .36), (cab, b, h - .04), SHELL, "paint", .1)
    m.prism([(cab, .36), (a, .36), (a, .98), (a - .55, h - .32), (cab, h - .26)], -b + .04, b - .04, SHELL, "paint",
            axis="Y", bevel=.04)
    m.prism([(a - .05, 1.0), (a - .55, h - .36), (a - .62, h - .36), (a - .12, 1.0)], -b + .1, b - .1, GLASS,
            "glass", axis="Y")
    for side in (-1., 1.):
        y = side * (b - .02)
        box(m, (cab + .15, y, 1.08), (a - .55, y + side * .014, h - .5), GLASS, "glass")
        box(m, (cab - .02, y, .5), (cab + .02, y + side * .012, h - .3), "#c9cbc6", "paint")
        box(m, (-a + .2, y, .5), (cab - .2, y + side * .01, .56), "#b8bbb6", "paint")
    box(m, (-a - .01, -b + .12, .5), (-a + .02, -.03, h - .2), "#d9dbd5", "paint")
    box(m, (-a - .01, .03, .5), (-a + .02, b - .12, h - .2), "#d9dbd5", "paint")
    box(m, (a - .02, -b + .1, .36), (a + .05, b - .1, .62), INK, "plastic", .03)
    box(m, (-a - .04, -b + .1, .36), (-a + .02, b - .1, .52), INK, "plastic", .03)
    wheels(m, (a - .85, -a + 1.0), b, .36, .24)
    lamps(m, a, b, .74, .13)
    mirrors(m, a - .6, b, 1.3)


def truck(m: Model, w: float, d: float, h: float) -> None:
    a, b = w / 2, d / 2
    split = a - 1.95
    box(m, (-a, -b + .04, .55), (a - .2, b - .04, .8), INK, "metal")
    box(m, (-a, -b, .8), (split - .1, b, h), SHELL, "paint", .06)
    box(m, (split, -b + .08, .55), (a, b - .08, h - .55), "#c8372b", "paint", .1)
    box(m, (a - .05, -b + .16, 1.5), (a + .012, b - .16, h - .7), GLASS, "glass")
    for side in (-1., 1.):
        y = side * (b - .08)
        box(m, (split + .25, y, 1.55), (a - .35, y + side * .014, h - .75), GLASS, "glass")
        for x in (-a + .02, split - .12):
            box(m, (x, side * b, .8), (x + .1, side * (b + .02), h), "#9aa5ab", "metal")
        box(m, (-a + .3, side * b, .82), (split - .3, side * (b + .015), .9), "#9aa5ab", "metal")
    for k in range(1, 7) if m.hero else ():
        x = -a + k * (split + a) / 7
        box(m, (x - .02, -b + .1, h), (x + .02, b - .1, h + .02), "#d7dad6", "paint")
    box(m, (-a - .03, -b + .1, .9), (-a + .01, b - .1, h - .1), "#d7dad6", "paint")
    box(m, (a - .02, -b + .14, .55), (a + .06, b - .14, .9), INK, "plastic", .03)
    wheels(m, (a - .95, -a + 1.3, -a + 2.25), b, .45, .28)
    lamps(m, a, b, .9, .14)
    mirrors(m, a - .5, b, 1.9)


def person(m: Model, vest: str | None, helmet: str | None, scale: float) -> None:
    hip, shoulder = .9 * scale, 1.43 * scale
    trousers = "#2d3640" if vest else "#30343a"
    shoe = "#15191d"
    for side in (-1., 1.):
        y = side * .095 * scale
        box(m, (-.07 * scale, y - .065 * scale, .08 * scale), (.07 * scale, y + .065 * scale, hip), trousers,
            "fabric", .02)
        box(m, (-.08 * scale, y - .06 * scale, 0.), (.14 * scale, y + .06 * scale, .08 * scale), shoe, "rubber", .02)
        arm = side * .25 * scale
        box(m, (-.055 * scale, arm - .05 * scale, .86 * scale), (.055 * scale, arm + .05 * scale, shoulder - .02),
            SHELL, "fabric", .02)
        if m.hero:
            m.sphere((0., arm, .82 * scale), .05 * scale, SKIN, "fabric", 10)
    box(m, (-.11 * scale, -.18 * scale, hip - .04), (.11 * scale, .18 * scale, shoulder + .02), SHELL, "fabric",
        .04)
    if vest:
        box(m, (-.12 * scale, -.185 * scale, hip + .02), (.12 * scale, .185 * scale, shoulder - .04), vest, "fabric",
            .03)
        for z in (hip + .12 * scale, hip + .26 * scale):
            box(m, (-.125 * scale, -.19 * scale, z), (.125 * scale, .19 * scale, z + .03 * scale), "#d9dcd3",
                "fabric")
    m.cylinder((0., 0., shoulder + .05 * scale), "Z", .05 * scale, .08 * scale, SKIN, "fabric", m.seg(10, 5))
    m.sphere((.01 * scale, 0., 1.62 * scale), .11 * scale, SKIN, "fabric", m.seg(14, 6))
    if helmet:
        m.sphere((.01 * scale, 0., 1.66 * scale), .125 * scale, helmet, "plastic", m.seg(14, 6), squash=.75)
        box(m, (.08 * scale, -.1 * scale, 1.63 * scale), (.17 * scale, .1 * scale, 1.65 * scale), helmet, "plastic")
    else:
        m.sphere((-.01 * scale, 0., 1.67 * scale), .108 * scale, "#2b2420", "fabric", m.seg(14, 6), squash=.7)


def pedestrian(m: Model, w: float, d: float, h: float) -> None:
    person(m, None, None, h / 1.75)


def worker(m: Model, w: float, d: float, h: float) -> None:
    person(m, "#f07a22", "#f2c230", h / 1.8)


def puff(m: Model, w: float, d: float, h: float) -> None:
    cloud = "#e6ebec"
    m.sphere((0., 0., .5), .5, cloud, "fabric", m.seg(18, 10), squash=.86)
    for k in range(5):
        a = k * tau / 5
        m.sphere((.28 * cos(a), .28 * sin(a), .42 + .1 * (k % 2)), .3, shade(cloud, .96 + .01 * k), "fabric",
                 m.seg(14, 8), squash=.85)


def mast(m: Model, w: float, d: float, h: float) -> None:
    for x, y in ((-.18, -.18), (.18, -.18), (.18, .18), (-.18, .18)):
        m.rod((x, y, 0.), (x * .3, y * .3, h - .3), .025, "#c03a2d" if x > 0 else "#e2dfd7", "paint", 6)
    for k in range(1, 6):
        z = k * (h - .3) / 6
        r = .18 * (1 - .7 * z / (h - .3))
        box(m, (-r, -r, z - .015), (r, r, z + .015), "#9da6ab", "metal")
    m.cylinder((0., 0., h - .25), "Z", .05, .3, "#7a858b", "metal", m.seg(10, 6))
    m.cylinder((0., 0., .03), "Z", .3, .06, "#5c6468", "concrete", m.seg(14, 8))
    m.cylinder((.24, 0., h * .55), "X", .16, .05, "#d7d9d4", "plastic", m.seg(16, 8))


def lamp(m: Model, w: float, d: float, h: float) -> None:
    m.sphere((0., 0., h / 2), w / 2, SHELL, "glow", m.seg(16, 10))


def signal(m: Model, w: float, d: float, h: float) -> None:
    m.cylinder((0., 0., h / 2), "Z", .07, h, "#3d464c", "paint", m.seg(12, 8))
    m.cylinder((0., 0., .04), "Z", .16, .08, "#2c3236", "metal", m.seg(12, 8))
    box(m, (.04, -.17, h - 1.05), (.32, .17, h - .02), "#22282c", "paint", .04)
    for k in range(3):
        z = h - .22 - k * .33
        m.cylinder((.33, 0., z), "X", .12, .03, "#121618", "plastic", m.seg(14, 8))
        box(m, (.32, -.15, z + .1), (.46, .15, z + .13), "#22282c", "paint")
    box(m, (-.02, -.02, h - .5), (.02, .9, h - .46), "#3d464c", "paint")
    box(m, (-.03, .8, h - .7), (.03, 1.25, h - .48), "#2f6b45", "paint")


def rooftop_fan(m: Model, w: float, d: float, h: float) -> None:
    r = w / 2
    m.cylinder((0., 0., .06), "Z", r * 1.05, .12, "#6f7a80", "galvanised", m.seg(24, 12))
    m.cylinder((0., 0., h * .55), "Z", r, h * .9, "#a6b0b5", "galvanised", m.seg(24, 12))
    m.ring(r * .86, r, h - .06, h, "#7d888e", "galvanised", m.seg(24, 12))
    for k in range(4):
        a = k * tau / 4 + tau / 8
        m.rod((r * .9 * cos(a), r * .9 * sin(a), h - .02), (0., 0., h - .02), .025, "#58636a", "metal", 6)
    m.cylinder((0., 0., h - .05), "Z", .12, .12, "#3c464c", "metal", m.seg(12, 8))


def rotor(m: Model, w: float, d: float, h: float) -> None:
    r = w / 2
    m.cylinder((0., 0., h / 2), "Z", r * .14, h, "#2f383d", "metal", m.seg(14, 8))
    for k in range(5):
        a = k * tau / 5
        tip = (r * .96 * cos(a), r * .96 * sin(a))
        side = (-sin(a) * r * .2, cos(a) * r * .2)
        m.prism([(r * .12 * cos(a), r * .12 * sin(a)), (tip[0] - side[0] * .4, tip[1] - side[1] * .4),
                 (tip[0] + side[0], tip[1] + side[1])], h * .3, h * .7, "#d6dbd8", "metal")


def tour_boat(m: Model, w: float, d: float, h: float) -> None:
    a, b = w / 2, d / 2
    m.prism([(-a, -b + .2), (a * .55, -b), (a, 0.), (a * .55, b), (-a, b - .2)], 0., .8, "#f1efe6", "paint",
            bevel=.04)
    m.prism([(-a + .1, -b + .3), (a * .5, -b + .1), (a * .9, 0.), (a * .5, b - .1), (-a + .1, b - .3)], .8, .86,
            "#8a6a48", "wood")
    box(m, (-a + .6, -b + .45, .86), (a * .4, b - .45, 1.75), GLASS, "glass", .06)
    box(m, (-a + .5, -b + .4, 1.75), (a * .45, b - .4, 1.86), "#f1efe6", "paint", .04)
    box(m, (-a + .02, -b + .25, .3), (a * .5, b - .25, .42), NAVY, "paint")
    for k in range(6):
        x = -a + .9 + k * (a * 1.3) / 6
        for side in (-1., 1.):
            m.cylinder((x, side * (b - .6), 2.1), "Z", .14, .4, "#c8372b" if k % 2 else "#e1ded4", "fabric",
                       m.seg(10, 6))
    m.rod((a * .3, 0., 1.86), (a * .3, 0., 2.6), .03, "#9aa5ab", "metal", 6)


def forklift(m: Model, w: float, d: float, h: float) -> None:
    a, b = w / 2, d / 2
    paint = "#f2b31b"
    box(m, (-a + .05, -b + .08, .18), (a - .62, b - .08, .9), paint, "paint", .06)
    box(m, (-a, -b + .1, .2), (-a + .5, b - .1, 1.05), "#33393d", "paint", .08)
    box(m, (-a + .55, -.28, .9), (-a + 1.05, .28, 1.0), INK, "fabric", .03)
    box(m, (-a + .55, -.26, 1.0), (-a + .62, .26, 1.45), INK, "fabric", .03)
    for x in (-a + .48, a - .7):
        for side in (-1., 1.):
            m.rod((x, side * (b - .14), .9), (x, side * (b - .14), h - .05), .035, "#2a3034", "metal", 8)
    box(m, (-a + .45, -b + .1, h - .08), (a - .65, b - .1, h), "#2a3034", "metal", .02)
    for k in range(1, 4):
        x = -a + .45 + k * (a * 2 - 1.1) / 4
        box(m, (x - .02, -b + .1, h - .07), (x + .02, b - .1, h - .02), "#2a3034", "metal")
    m.cylinder((-a + 1.25, -.18, 1.2), "Z", .16, .04, "#20262a", "rubber", m.seg(14, 8))
    m.rod((-a + 1.25, -.18, 1.0), (-a + 1.18, -.18, 1.18), .025, "#20262a", "metal", 6)
    for side in (-1., 1.):
        box(m, (a - .6, side * .3 - .05, .12), (a - .5, side * .3 + .05, h - .1), "#3a4146", "metal", .01)
        box(m, (a - .5, side * .25 - .06, .05), (a, side * .25 + .06, .1), "#2d3337", "metal", .01)
        box(m, (a - .52, side * .25 - .06, .05), (a - .46, side * .25 + .06, .7), "#2d3337", "metal", .01)
    box(m, (a - .58, -.34, .7), (a - .52, .34, .78), "#3a4146", "metal")
    box(m, (a - .58, -.34, .2), (a - .52, .34, .28), "#3a4146", "metal")
    box(m, (a - .5, -.42, .12), (a - .02, .42, .26), "#a57d4f", "wood", .01)
    box(m, (a - .45, -.38, .26), (a - .06, .38, .62), "#b98d5c", "cardboard", .02)
    box(m, (a - .45, -.39, .42), (a - .06, .39, .45), "#e2dfd5", "plastic")
    m.cylinder((-a + .65, 0., h + .06), "Z", .06, .12, AMBER, "glow", m.seg(12, 8))
    wheels(m, (a - .85, -a + .45), b, .23, .18)
    box(m, (-a + .9, -.22, .55), (-a + 1.25, .22, .9), "#1e2427", "plastic")
    m.sphere((-a + .85, 0., 1.55), .11, SKIN, "fabric", m.seg(12, 8))
    m.sphere((-a + .85, 0., 1.59), .12, "#f2c230", "plastic", m.seg(12, 8), squash=.75)
    box(m, (-a + .72, -.19, 1.0), (-a + .98, .19, 1.45), "#f07a22", "fabric", .04)


def tugger(m: Model, w: float, d: float, h: float) -> None:
    a, b = w / 2, d / 2
    paint = "#e8742a"
    box(m, (-a + .1, -b + .06, .16), (a - .02, b - .06, .62), paint, "paint", .08)
    box(m, (a - .5, -b + .1, .62), (a - .04, b - .1, .95), paint, "paint", .06)
    box(m, (a - .2, -b + .14, .95), (a - .16, b - .14, h - .05), "#2a3034", "metal")
    for side in (-1., 1.):
        m.rod((-a + .2, side * (b - .12), .62), (-a + .2, side * (b - .12), h - .02), .03, "#2a3034", "metal", 8)
        m.rod((a - .18, side * (b - .12), .95), (a - .18, side * (b - .12), h - .02), .03, "#2a3034", "metal", 8)
    box(m, (-a + .15, -b + .08, h - .06), (a - .12, b - .08, h), "#2a3034", "metal", .02)
    box(m, (-a + .25, -.3, .62), (a - .6, .3, .72), INK, "fabric", .03)
    box(m, (-a + .2, -.3, .72), (-a + .28, .3, 1.08), INK, "fabric", .03)
    m.cylinder((a - .55, 0., 1.02), "Y", .14, .04, "#20262a", "rubber", m.seg(14, 8))
    box(m, (-a - .02, -.08, .2), (-a + .12, .08, .3), "#3a4146", "metal")
    m.cylinder((-a + .2, 0., h + .05), "Z", .05, .1, AMBER, "glow", m.seg(12, 8))
    wheels(m, (a - .32, -a + .38), b - .02, .18, .14)
    box(m, (-a + .42, -.2, .72), (-a + .66, .2, 1.12), "#f07a22", "fabric", .03)
    m.sphere((-a + .54, 0., 1.22), .1, SKIN, "fabric", m.seg(12, 8))
    m.sphere((-a + .54, 0., 1.26), .11, "#f2c230", "plastic", m.seg(12, 8), squash=.75)


def cart(m: Model, w: float, d: float, h: float) -> None:
    a, b = w / 2, d / 2
    box(m, (-a + .1, -b + .04, .2), (a - .1, b - .04, .28), "#5d6b74", "galvanised", .02)
    for x in (-a + .12, a - .12):
        for side in (-1., 1.):
            m.rod((x, side * (b - .06), .28), (x, side * (b - .06), h - .1), .02, "#4b5860", "galvanised", 6)
    box(m, (-a + .1, -b + .04, h - .5), (a - .1, b - .04, h - .46), "#5d6b74", "galvanised")
    colours = ("#2f5d8a", "#c8372b", "#d79a2b", "#3c6f43")
    for k, (x, y) in enumerate(((-.32, -.2), (.32, -.2), (-.32, .2), (.32, .2))):
        box(m, (x - .27, y - .17, .28), (x + .27, y + .17, .62), colours[k % 4], "plastic", .02)
        box(m, (x - .27, y - .17, h - .46), (x + .27, y + .17, h - .14), colours[(k + 2) % 4], "plastic", .02)
    box(m, (-a, -.06, .18), (-a + .14, .06, .26), "#3a4146", "metal")
    box(m, (a - .14, -.06, .18), (a, .06, .26), "#3a4146", "metal")
    for x in (-a + .28, a - .28):
        for side in (-1., 1.):
            m.cylinder((x, side * (b - .12), .1), "Y", .1, .07, TYRE, "rubber", m.seg(12, 8))


def agv(m: Model, w: float, d: float, h: float) -> None:
    a, b = w / 2, d / 2
    box(m, (-a, -b, .04), (a, b, .36), "#dfe2df", "paint", .08)
    box(m, (-a - .01, -b + .1, .14), (-a + .02, b - .1, .26), INK, "plastic")
    box(m, (a - .02, -b + .1, .14), (a + .01, b - .1, .26), INK, "plastic")
    for side in (-1., 1.):
        box(m, (-a + .1, side * b, .18), (a - .1, side * (b + .006), .24), AMBER, "glow")
    m.cylinder((0., 0., .38), "Z", .3, .04, "#3a4146", "metal", m.seg(18, 10))
    for x in (-a + .08, a - .08):
        for y in (-b + .08, b - .08):
            m.rod((x, y, .4), (x, y, h), .025, "#4b5860", "galvanised", 6)
    for k in range(4):
        z = .45 + k * (h - .5) / 3.4
        box(m, (-a + .05, -b + .05, z), (a - .05, b - .05, z + .03), "#6c7a82", "galvanised")
        if k < 3:
            for j, y in enumerate((-b + .28, b - .28)):
                box(m, (-a + .12, y - .2, z + .03), (a - .12, y + .2, z + .3), "#2f5d8a" if (k + j) % 2 else "#d79a2b",
                    "plastic", .02)


def scrubber(m: Model, w: float, d: float, h: float) -> None:
    a, b = w / 2, d / 2
    body = NAVY
    box(m, (-a + .05, -b + .03, .14), (a - .2, b - .03, .78), body, "paint", .1)
    box(m, (a - .32, -b + .1, .1), (a - .02, b - .1, .55), "#e2dfd5", "plastic", .06)
    box(m, (-a, -b + .02, .02), (-a + .25, b - .02, .1), "#e9b126", "rubber", .02)
    box(m, (-a + .25, -.26, .78), (a - .55, .26, .88), INK, "fabric", .03)
    box(m, (-a + .2, -.26, .88), (-a + .28, .26, 1.18), INK, "fabric", .03)
    m.cylinder((a - .38, 0., 1.02), "Z", .13, .04, "#20262a", "rubber", m.seg(12, 8))
    m.rod((a - .4, 0., .78), (a - .38, 0., 1.0), .025, "#20262a", "metal", 6)
    m.cylinder((-a + .3, 0., h - .04), "Z", .05, .08, AMBER, "glow", m.seg(12, 8))
    wheels(m, (a - .2, -a + .3), b, .14, .1)
    box(m, (-a + .42, -.19, .88), (-a + .68, .19, 1.2), "#f07a22", "fabric", .03)
    m.sphere((-a + .55, 0., 1.29), .1, SKIN, "fabric", m.seg(12, 8))
    m.sphere((-a + .55, 0., 1.33), .11, "#e2dfd5", "plastic", m.seg(12, 8), squash=.75)


def trolley(m: Model, w: float, d: float, h: float) -> None:
    a, b = w / 2, d / 2
    front = a - .02
    box(m, (-.05, -b + .02, .16), (front, b - .02, .22), "#5d6b74", "galvanised", .02)
    for x in (-.03, front - .03):
        for y in (-b + .04, b - .04):
            m.rod((x, y, .22), (x, y, 1.25), .016, "#4b5860", "galvanised", 6)
    for z in (.6, .95, 1.25):
        box(m, (-.05, -b + .02, z - .01), (front, b - .02, z + .01), "#5d6b74", "galvanised")
    for k, x in enumerate((.12, .42)):
        box(m, (x - .14, -.24, .22), (x + .14, .24, .55), "#b98d5c", "cardboard", .015)
        box(m, (x - .12, -.22, .62), (x + .12, .22, .9), "#2f5d8a" if k else "#c8372b", "plastic", .015)
    for x in (.02, front - .06):
        for side in (-1., 1.):
            m.cylinder((x, side * (b - .08), .07), "Y", .07, .05, TYRE, "rubber", m.seg(10, 6))
    m.rod((-.06, -b + .06, 1.05), (-.06, b - .06, 1.05), .018, "#20262a", "rubber", 8)
    with_person = -a + .32
    for side in (-1., 1.):
        y = side * .09
        box(m, (with_person - .07, y - .06, .08), (with_person + .07, y + .06, .88), "#2d3640", "fabric", .02)
        box(m, (with_person - .08, y - .06, 0.), (with_person + .14, y + .06, .08), "#15191d", "rubber", .02)
        m.rod((with_person + .02, side * .2, 1.38), (-.06, side * .2, 1.06), .045, SHELL, "fabric", 8)
    box(m, (with_person - .11, -.17, .86), (with_person + .11, .17, 1.42), SHELL, "fabric", .04)
    box(m, (with_person - .12, -.175, .9), (with_person + .12, .175, 1.38), "#f2c230", "fabric", .03)
    m.sphere((with_person + .01, 0., 1.58), .11, SKIN, "fabric", m.seg(12, 8))
    m.sphere((with_person, 0., 1.63), .105, "#2b2420", "fabric", m.seg(12, 8), squash=.7)


def fan_cage(m: Model, w: float, d: float, h: float) -> None:
    r = w / 2
    hub = h - r
    m.cylinder((0., 0., .03), "Z", .32, .06, "#2a3034", "metal", m.seg(18, 10))
    m.rod((0., 0., .06), (0., 0., hub - r * .3), .035, "#4b5860", "metal", 8)
    for k in range(24):
        a = k * tau / 24
        b_ = (k + 1) * tau / 24
        m.rod((r * cos(a), -.08, hub + r * sin(a)), (r * cos(b_), -.08, hub + r * sin(b_)), .018, "#3a4146",
              "metal", 6)
        m.rod((r * cos(a), .08, hub + r * sin(a)), (r * cos(b_), .08, hub + r * sin(b_)), .018, "#3a4146",
              "metal", 6)
    for k in range(8):
        a = k * tau / 8
        m.rod((0., -.08, hub), (r * cos(a), -.08, hub + r * sin(a)), .007, "#4b5860", "metal", 4)
        m.rod((0., .08, hub), (r * cos(a), .08, hub + r * sin(a)), .007, "#4b5860", "metal", 4)
        m.rod((r * cos(a), -.08, hub + r * sin(a)), (r * cos(a), .08, hub + r * sin(a)), .012, "#3a4146",
              "metal", 4)
    m.cylinder((0., .16, hub), "Y", .16, .16, "#2a3034", "metal", m.seg(14, 8))
    box(m, (-.06, -.05, hub - r * .35), (.06, .05, hub - r * .2), "#3a4146", "metal")


def fan_blades(m: Model, w: float, d: float, h: float) -> None:
    r = w / 2
    m.cylinder((0., 0., 0.), "Y", r * .16, .1, "#2a3034", "metal", m.seg(14, 8))
    for k in range(3):
        a = k * tau / 3
        root, tip = r * .14, r * .9
        side = (-sin(a), cos(a))
        pts = [(root * cos(a) - side[0] * .04, root * sin(a) - side[1] * .04),
               (tip * cos(a) - side[0] * .1, tip * sin(a) - side[1] * .1),
               (tip * cos(a) + side[0] * .16, tip * sin(a) + side[1] * .16),
               (root * cos(a) + side[0] * .06, root * sin(a) + side[1] * .06)]
        m.prism(pts, -.012, .012, "#c9ced0", "metal", axis="Y")


def stacklight(m: Model, w: float, d: float, h: float) -> None:
    m.cylinder((0., 0., .02), "Z", .05, .04, "#2a3034", "metal", m.seg(12, 8))
    m.rod((0., 0., .04), (0., 0., h * .45), .012, "#4b5860", "metal", 6)
    for k, colour in enumerate(("#3fae4a", "#e9a524", "#c8372b")):
        z = h * .45 + k * h * .17
        m.cylinder((0., 0., z + h * .08), "Z", .038, h * .15, shade(colour, .55), "plastic", m.seg(12, 8))
    m.cylinder((0., 0., h - .01), "Z", .04, .02, "#2a3034", "metal", m.seg(12, 8))


def tractor(m: Model, w: float, d: float, h: float) -> None:
    a, b = w / 2, d / 2
    paint = "#2f7a3a"
    box(m, (-a + .9, -.42, .6), (a - .2, .42, 1.25), paint, "paint", .08)
    box(m, (a - .25, -.38, .55), (a, .38, 1.2), "#22292d", "metal", .05)
    box(m, (-a + .2, -.62, .95), (-a + 1.5, .62, 2.55), GLASS, "glass", .05)
    box(m, (-a + .15, -.68, 2.55), (-a + 1.55, .68, 2.65), paint, "paint", .04)
    for x in (-a + .2, -a + 1.5):
        for side in (-1., 1.):
            box(m, (x - .04, side * .62 - .04, .95), (x + .04, side * .62 + .04, 2.56), "#22292d", "metal")
    m.cylinder((a - .9, .25, 1.6), "Z", .05, .8, "#22292d", "metal", m.seg(10, 6))
    box(m, (-a + .4, -.3, .95), (-a + .9, .3, 1.05), INK, "fabric")
    for side in (-1., 1.):
        m.cylinder((-a + .85, side * (b - .25), .8), "Y", .8, .5, TYRE, "rubber", m.seg(24, 14))
        m.cylinder((-a + .85, side * (b + .002), .8), "Y", .45, .02, "#e2b52a", "paint", m.seg(16, 8))
        m.cylinder((a - .75, side * (b - .35), .48), "Y", .48, .3, TYRE, "rubber", m.seg(20, 10))
        m.cylinder((a - .75, side * (b - .19), .48), "Y", .27, .02, "#e2b52a", "paint", m.seg(14, 8))
        box(m, (-a + .4, side * (b - .55), 1.62), (-a + 1.3, side * (b - .02), 1.68), paint, "paint", .02)
    box(m, (-a - .45, -.1, .5), (-a + .1, .1, .6), "#22292d", "metal")
    box(m, (-a - .5, -b + .05, .25), (-a - .3, b - .05, .55), "#c8372b", "paint", .03)
    for k in range(7):
        y = -b + .25 + k * (2 * b - .5) / 6
        m.rod((-a - .4, y, .3), (-a - .55, y, .02), .025, "#3a4146", "metal", 6)
    m.cylinder((-a + .85, 0., 2.72), "Z", .06, .12, AMBER, "glow", m.seg(12, 8))


def wrapper(m: Model, w: float, d: float, h: float) -> None:
    m.ring(.84, .98, 0., .09, "#3a4146", "paint", m.seg(40, 20))
    for k in range(12):
        a = k * tau / 12
        m.prism([(.86 * cos(a), .86 * sin(a)), (.96 * cos(a), .96 * sin(a)),
                 (.96 * cos(a + .2), .96 * sin(a + .2)), (.86 * cos(a + .2), .86 * sin(a + .2))], .09, .095,
                "#e7b416" if k % 2 else "#1d2326", "hazard")
    box(m, (-1.12, -.16, 0.), (-.94, .16, h), "#e2dfd5", "paint", .02)
    box(m, (-1.2, -.3, 0.), (-.86, .3, .12), "#3a4146", "paint", .02)
    box(m, (-.95, -.22, 1.05), (-.78, .22, 1.42), "#c8372b", "paint", .03)
    m.cylinder((-.74, 0., 1.24), "Z", .06, .5, "#dfe6e8", "plastic", m.seg(14, 8))
    m.rod((-.74, -.16, 1.0), (-.74, -.16, 1.48), .015, "#4b5860", "metal", 6)
    box(m, (-1.18, .32, .7), (-.95, .52, 1.32), "#2a3034", "paint", .02)
    box(m, (-.96, .36, 1.05), (-.94, .48, 1.25), "#56e04a", "glow")
    m.cylinder((-1.03, 0., h + .05), "Z", .05, .1, AMBER, "glow", m.seg(12, 8))


def wrapped_load(m: Model, w: float, d: float, h: float) -> None:
    m.cylinder((0., 0., .03), "Z", .8, .06, "#5d6b74", "galvanised", m.seg(40, 20))
    for k in range(8):
        a = k * tau / 8
        box(m, (.55 * cos(a) - .03, .55 * sin(a) - .03, .06), (.55 * cos(a) + .03, .55 * sin(a) + .03, .065),
            "#2a3034", "metal")
    box(m, (-.6, -.5, .06), (.6, .5, .2), "#a57d4f", "wood", .01)
    colours = ("#b98d5c", "#c99a64", "#a9804f", "#b48a58")
    for layer in range(4):
        z = .2 + layer * .32
        for i, (x, y) in enumerate(((-.3, -.25), (.3, -.25), (-.3, .25), (.3, .25))):
            box(m, (x - .29, y - .24, z), (x + .29, y + .24, z + .31), colours[(i + layer) % 4], "cardboard", .015)
    box(m, (-.615, -.515, .18), (.615, .515, .96), "#dfe9ee", "clear")
    box(m, (-.62, -.3, .5), (-.615, .3, .7), "#f2f0e6", "label")
    box(m, (.615, -.2, .3), (.62, .2, .45), "#e0a526", "label")
    for z in (.4, .8):
        box(m, (-.62, -.52, z), (.62, .52, z + .05), "#2f5d8a", "plastic")


def conveyor(m: Model, w: float, d: float, h: float) -> None:
    a, b = w / 2, d / 2
    top = h - .17
    frame = "#e0a526"
    for side in (-1., 1.):
        y = side * (b - .04)
        box(m, (-a, y - .04, top - .16), (a, y + .04, top + .03), frame, "paint", .01)
        box(m, (-a, y - .015, top + .03), (a, y + .015, h), "#a9b4ba", "metal", .005)
        for x in (-a + .12, a - .12):
            box(m, (x - .035, y - .035, 0.), (x + .035, y + .035, top - .16), "#3a4146", "metal", .005)
            box(m, (x - .07, y - .06, 0.), (x + .07, y + .06, .02), "#2a3034", "metal")
    for x in (-a + .12, a - .12):
        box(m, (x - .02, -b + .06, .22), (x + .02, b - .06, .26), "#3a4146", "metal")
    box(m, (-a, -b + .08, top - .03), (a, b - .08, top), "#262c30", "rubber")
    rollers = 9 if m.hero else 4
    for k in range(rollers):
        x = -a + (k + .5) * w / rollers
        m.cylinder((x, 0., top - .06), "Y", .035, d - .16, "#9aa6ad", "metal", m.seg(12, 6))
    box(m, (-a + .3, b - .04, top - .12), (-a + .42, b + .02, top - .02), "#c8372b", "plastic", .01)


def tote(m: Model, w: float, d: float, h: float) -> None:
    a, b = w / 2, d / 2
    wall = .025
    box(m, (-a + .02, -b + .02, 0.), (a - .02, b - .02, .03), SHELL, "plastic", .01)
    box(m, (-a, -b, .03), (a, -b + wall, h), SHELL, "plastic", .006)
    box(m, (-a, b - wall, .03), (a, b, h), SHELL, "plastic", .006)
    box(m, (-a, -b, .03), (-a + wall, b, h), SHELL, "plastic", .006)
    box(m, (a - wall, -b, .03), (a, b, h), SHELL, "plastic", .006)
    box(m, (-a + wall, -b + wall, .03), (a - wall, b - wall, .05), "#3b4248", "plastic")
    for side in (-1., 1.):
        box(m, (side * a - .004, -.07, h - .08), (side * a + .004, .07, h - .04), "#2a3034", "plastic")
    box(m, (-a * .6, -b * .55, .05), (a * .2, b * .5, h * .72), "#b98d5c", "cardboard", .01)
    box(m, (-a * .6, -.012, h * .72 - .002), (a * .2, .012, h * .72 + .002), "#d9c7a0", "plastic")


def mover(name: str, size: tuple[float, float, float], build: Callable[..., None],
          **options: str | float | bool) -> Spec:
    return Spec(name, "dressing", "field", size, build, solid=False, family="movers", dirt=0.02,
                options=tuple(options.items()), far_budget=900)


SPECS = (
    mover("city_taxi", (4.6, 1.85, 1.55), taxi),
    mover("city_bus", (12.0, 2.55, 3.1), bus),
    mover("city_van", (5.6, 2.0, 2.45), van),
    mover("city_truck", (7.8, 2.45, 3.4), truck),
    mover("city_pedestrian", (.55, .5, 1.75), pedestrian),
    mover("city_steam", (1.4, 1.4, 1.0), puff),
    mover("city_mast", (.6, .6, 3.2), mast),
    mover("city_lamp", (.3, .3, .3), lamp),
    mover("city_signal", (.5, 1.3, 3.4), signal),
    mover("city_fan", (1.6, 1.6, .8), rooftop_fan),
    mover("city_fan_rotor", (1.5, 1.5, .1), rotor),
    mover("city_tour_boat", (9.0, 3.0, 2.6), tour_boat),
    mover("floor_forklift", (2.4, 1.1, 1.9), forklift),
    mover("floor_tugger", (1.6, .9, 1.6), tugger),
    mover("floor_cart", (1.45, .9, 1.35), cart),
    mover("floor_agv", (1.15, .95, 1.75), agv),
    mover("floor_worker", (.55, .5, 1.8), worker),
    mover("floor_scrubber", (1.25, .8, 1.3), scrubber),
    mover("floor_trolley", (1.5, .75, 1.65), trolley),
    mover("floor_fan", (1.1, .4, 1.6), fan_cage),
    mover("floor_fan_blades", (1.0, .1, 1.0), fan_blades),
    mover("floor_stacklight", (.1, .1, .5), stacklight),
    mover("field_tractor", (4.2, 2.1, 2.8), tractor),
    mover("floor_wrapper", (2.3, 2.0, 2.0), wrapper),
    mover("floor_wrapper_load", (1.6, 1.6, 1.5), wrapped_load),
    mover("floor_conveyor", (2.0, .8, .95), conveyor),
    mover("floor_tote", (.6, .4, .32), tote),
)
