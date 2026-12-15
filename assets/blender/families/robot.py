"""Robot."""
from __future__ import annotations

import math

from mathutils import Matrix, Vector

from minimac_kit import (AMBER, AXES, BLACK, BOLT, BRASS, CHROME, DARK, GLOW, INK, Model, ORANGE, RUBBER, SHELL, Side,
                         Spec, TEAL, WHITE, ZINC, sector)

TREAD = "#141d24"
HUB = "#9aa9b1"
FRAME = "#1d2a33"
PANEL = "#25343e"


def radial(a: float, r: float, z: float) -> tuple[Vector, Vector]:
    out = Vector((math.cos(a), math.sin(a), 0.))
    return out * r + Vector((0., 0., z)), out


def tyre(m: Model, c: Vector, side: int) -> None:
    m.cylinder(c, "Y", .088, .064, BLACK, "rubber", m.seg(72, 28), bevel=.008)
    lugs = m.seg(56, 22)
    for k in range(lugs):
        for half, shift in ((-1, 0.), (1, math.pi / lugs)):
            t = 2 * math.pi * k / lugs + shift
            frame = Matrix.Translation(c) @ Matrix.Rotation(-t, 4, "Y")
            m.block((.014, .027, .012), frame @ Matrix.Translation((.093, half * .0165, 0.)), TREAD, "rubber",
                    bevel=m.pick(.002, 0.))
            if m.hero:
                m.block((.007, .006, .009), frame @ Matrix.Translation((.0905, half * .0305, 0.)), TREAD, "rubber",
                        bevel=.0012)
        if m.hero:
            t = 2 * math.pi * (k + .5) / lugs
            frame = Matrix.Translation(c) @ Matrix.Rotation(-t, 4, "Y")
            m.block((.006, .008, .004), frame @ Matrix.Translation((.0895, 0., 0.)), TREAD, "rubber", bevel=.001)
    if not m.hero:
        return
    for face in (-1, 1):
        y = c.y + face * .032
        for k in range(36):
            t = 2 * math.pi * k / 36
            frame = Matrix.Translation((c.x, y, c.z)) @ Matrix.Rotation(-t, 4, "Y")
            m.block((.012, .0016, .0028), frame @ Matrix.Translation((.074, 0., 0.)), "#1a242b", "rubber")


def rim(m: Model, c: Vector, side: int) -> None:
    m.cylinder(c, "Y", .064, .068, HUB, "metal", m.seg(48, 20), bevel=.004)
    m.cylinder(c + Vector((0., side * .02, 0.)), "Y", .05, .034, DARK, "metal", m.seg(40, 14))
    m.cylinder(c + Vector((0., side * .038, 0.)), "Y", .03, .01, CHROME, "metal", m.seg(32, 14), bevel=.003)
    if m.hero:
        m.cylinder(c + Vector((0., side * .0345, 0.)), "Y", .061, .003, "#b4c0c7", "metal", 48)
        for k in range(10):
            a = 2 * math.pi * k / 10
            spoke = Matrix.Translation(c + Vector((0., side * .034, 0.))) @ Matrix.Rotation(-a, 4, "Y")
            m.block((.026, .005, .008), spoke @ Matrix.Translation((.045, 0., 0.)), DARK, "metal", bevel=.0012)
        for k in range(5):
            a = 2 * math.pi * k / 5 + .3
            spot = c + Vector((math.cos(a) * .021, side * .043, math.sin(a) * .021))
            m.bolt(spot, Vector((0., side, 0.)), BOLT, .7)
        m.cylinder(c + Vector((0., side * .0445, 0.)), "Y", .009, .003, BLACK, "plastic", 16)
        m.cylinder(c + Vector((0., side * .025, -.055)), "Y", .0035, .012, BRASS, "metal", 8)
    else:
        for k in range(5):
            a = 2 * math.pi * k / 5
            m.block((.03, .004, .009), Matrix.Translation(c + Vector((0., side * .034, 0.)))
                    @ Matrix.Rotation(-a, 4, "Y") @ Matrix.Translation((.047, 0., 0.)), DARK, "metal")


def drive(m: Model, side: int) -> None:
    c = Vector((0., side * .235, .1))
    tyre(m, c, side)
    rim(m, c, side)
    m.cylinder((0., side * .193, .1), "Y", .05, .028, PANEL, "metal", m.seg(32, 12), bevel=.003)
    m.box((-.13, side * .192 - .006, .082), (-.02, side * .192 + .006, .112), DARK, "metal", bevel=.003)
    m.cylinder((-.12, side * .193, .097), "Y", .014, .02, CHROME, "metal", m.seg(16, 8))
    if m.hero:
        m.tube([(-.12, side * .2, .097), (-.12, side * .2, .06), (-.1, side * .196, .05)], .004, BLACK, "rubber", 8)


def fender(m: Model, side: int) -> None:
    y_in, y_out = sorted((side * .19, side * .256))
    liner = [(x, z + .1) for x, z in sector(.104, .11, .2, math.pi - .2, m.seg(48, 14))]
    m.prism(liner, y_in, y_out, DARK, "paint", axis="Y")
    y0, y1 = sorted((side * .254, side * .272))
    shell = [(x, z + .1) for x, z in sector(.108, .123, .12, math.pi - .12, m.seg(64, 16))]
    m.prism(shell, y0, y1, ORANGE, "plastic", axis="Y", bevel=m.pick(.004, .002))
    for x in (-.119, .119):
        ya, yb = sorted((side * .2, side * .27))
        m.box((x - .006, ya, .1), (x + .006, yb, .118), FRAME, "metal", bevel=m.pick(.0015, 0.))
    if not m.hero:
        return
    for a in (.55, math.pi / 2, math.pi - .55):
        m.bolt(Vector((math.cos(a) * .123, side * .263, .1 + math.sin(a) * .123)), Vector((math.cos(a), 0., math.sin(a))),
               BOLT, .6)
    lip = [(x, z + .1) for x, z in sector(.121, .1245, .14, math.pi - .14, 64)]
    yl0, yl1 = sorted((side * .2705, side * .2735))
    m.prism(lip, yl0, yl1, BLACK, "rubber", axis="Y")
    for x in (-.119, .119):
        for z in (.104, .114):
            m.bolt(Vector((x, side * .2705, z)), Vector((0., side, 0.)), BOLT, .45)


def handle(m: Model) -> None:
    x = -.215
    m.tube([(x, -.085, .48), (x, -.085, .505), (x, -.068, .522), (x, .068, .522), (x, .085, .505), (x, .085, .48)],
           .0075, FRAME, "metal", m.seg(16, 8))
    for y in (-.085, .085):
        m.box((x - .018, y - .014, .476), (x + .018, y + .014, .486), DARK, "metal", bevel=m.pick(.003, 0.))
        if m.hero:
            for dx in (-.011, .011):
                m.bolt(Vector((x + dx, y, .486)), AXES["Z"], BOLT, .55)
    if not m.hero:
        return
    m.cylinder((x, 0., .522), "Y", .0105, .11, RUBBER, "rubber", 20)
    for k in range(11):
        m.cylinder((x, -.05 + k * .01, .522), "Y", .0118, .003, BLACK, "rubber", 20)


def hatch(m: Model) -> None:
    m.box((-.016, -.19, .468), (.08, -.07, .477), FRAME, "paint")
    m.box((-.011, -.185, .477), (.075, -.075, .482), SHELL, "plastic", bevel=m.pick(.002, 0.))
    if not m.hero:
        return
    for y in (-.165, -.095):
        m.cylinder((-.011, y, .4815), "Y", .003, .024, ZINC, "metal", 12)
        m.box((-.009, y - .011, .482), (.006, y + .011, .4828), ZINC, "metal")
    for y in (-.16, -.1):
        m.cylinder((.064, y, .4832), "Z", .0062, .0024, CHROME, "metal", 16, bevel=.0006)
        m.box((.0605, y - .0007, .4844), (.0675, y + .0007, .4852), BLACK, "metal")
    for k in range(6):
        y = -.168 + k * .012
        m.box((.012, y, .4818), (.046, y + .005, .4824), FRAME, "paint")
    m.box((.012, -.098, .482), (.046, -.084, .4826), WHITE, "label")
    for k in range(3):
        m.box((.015 + k * .01, -.094, .4826), (.021 + k * .01, -.088, .483), INK, "label")


def gland(m: Model, point: Vector, normal: Vector, plug: bool) -> None:
    m.cylinder(point + normal * .003, normal, .0085, .006, ZINC, "metal", m.seg(6, 6), bevel=m.pick(.0006, 0.))
    m.cylinder(point + normal * .0075, normal, .0068, .004, BLACK if plug else FRAME, "plastic", m.seg(16, 8),
               top=.0045)
    if m.hero:
        m.cylinder(point + normal * .0003, normal, .0105, .0006, BLACK, "rubber", 18)


def glands(m: Model) -> None:
    gland(m, Vector((-.165, -.11, .49)), AXES["Z"], False)
    toward_mast = Vector((-.807, -.59, 0.)).normalized()
    gland(m, Vector((-.05, 0., .57)) + toward_mast * .038, toward_mast, False)
    for a in (math.pi - .45, math.pi + .45):
        point, out = radial(a, .3, .2)
        gland(m, point, out, True)


def bumper_mounts(m: Model) -> None:
    for a, z in ((-.75, .168), (-.28, .168), (.28, .168), (.75, .168), (math.pi - .62, .158), (math.pi - .3, .158),
                 (math.pi + .3, .158), (math.pi + .62, .158)):
        point, out = radial(a, .296, z)
        frame = Matrix.Translation(point) @ Matrix.Rotation(a, 4, "Z")
        m.block((.032, .026, .006), frame, FRAME, "metal", bevel=m.pick(.0012, 0.))
        if m.hero:
            for dr in (-.008, .008):
                m.bolt(point + out * dr + Vector((0., 0., .003)), AXES["Z"], BOLT, .45)
    if not m.hero:
        return
    for k in range(36):
        a = -.93 + 1.86 * k / 35
        point, out = radial(a, .3175, .1145)
        m.block((.003, .006, .024), Matrix.Translation(point) @ Matrix.Rotation(a, 4, "Z"), "#1b2228", "rubber",
                bevel=.0008)
    for k in range(30):
        a = math.pi - .88 + 1.76 * k / 29
        point, out = radial(a, .3135, .11)
        m.block((.003, .007, .07), Matrix.Translation(point) @ Matrix.Rotation(a, 4, "Z"), "#1b2228", "rubber",
                bevel=.0008)
    for a in (-1.02, 1.02):
        point, out = radial(a, .302, .115)
        m.cylinder(point, out, .012, .012, BLACK, "rubber", 16, bevel=.002)
    for a in (-.5, .5):
        point, out = radial(a, .285, .06)
        m.tube([point, point + Vector((0., 0., -.012)), point - out * .03 + Vector((0., 0., -.014))], .0025, BLACK,
               "rubber", 8)


def charging_shoe(m: Model) -> None:
    m.box((-.302, -.062, .172), (-.296, .062, .238), DARK, "metal", bevel=m.pick(.002, 0.))
    m.box((-.313, -.052, .186), (-.307, .052, .226), INK, "paint", bevel=m.pick(.0018, 0.))
    for y0, y1 in ((.008, .03), (-.03, -.008)):
        m.box((-.3172, y0, .194), (-.313, y1, .218), BRASS, "metal", bevel=m.pick(.0012, 0.))
    if not m.hero:
        return
    for y in (-.045, .045):
        for z in (.193, .219):
            m.cylinder((-.307, y, z), "X", .0026, .014, CHROME, "metal", 10)
            pts = [Vector((-.302 - .005 * i / 24, y + .0042 * math.cos(i * math.pi / 4),
                           z + .0042 * math.sin(i * math.pi / 4))) for i in range(25)]
            m.tube(pts, .0007, "#c7cfd4", "metal", 6)
            m.cylinder((-.3135, y, z), "X", .0042, .0016, ZINC, "metal", 6)
    m.cylinder((-.31, 0., .229), "Y", .0028, .108, CHROME, "metal", 12)
    for y in (-.054, .054):
        m.cylinder((-.31, y, .229), "Y", .0045, .004, ZINC, "metal", 6)
    for y in (-.019, .019):
        m.tube([(-.31, y, .19), (-.305, y, .182), (-.299, y * 1.6, .178)], .0018, "#b8452c", "rubber", 8)
    for z in (.177, .233):
        for y in (-.055, .055):
            m.bolt(Vector((-.302, y, z)), Vector((-1., 0., 0.)), BOLT, .45)
    m.box((-.3135, -.006, .19), (-.313, .006, .222), FRAME, "plastic")


def fasteners(m: Model) -> None:
    for a in (-.72, -.3, .3, .72, math.pi - .72, math.pi - .3, math.pi + .3, math.pi + .72):
        point, out = radial(a, .3, .224)
        m.bolt(point, out, BOLT, .6)
    if not m.hero:
        return
    gap = .024
    for k in range(4):
        a0 = -math.pi / 4 + k * math.pi / 2 + gap / 2
        for a in (a0 + .05, a0 + math.pi / 2 - gap - .05):
            for z in (.27, .315):
                point, out = radial(a, .292, z)
                m.bolt(point, out, BOLT, .55)
    for a in (-.55, .55, math.pi - .55, math.pi + .55):
        point, out = radial(a, .3, .14)
        m.block((.0012, .004, .19), Matrix.Translation(point + out * .0004) @ Matrix.Rotation(a, 4, "Z"), "#0b141a",
                "paint")


def led_ring(m: Model, round_: int) -> None:
    if not m.hero:
        m.cylinder((0., 0., .2475), "Z", .297, .015, GLOW, "glow", round_)
        return
    m.cylinder((0., 0., .2475), "Z", .29, .015, "#0b141a", "paint", round_)
    cells = 48
    for k in range(cells):
        a0 = 2 * math.pi * k / cells + .012
        m.prism(sector(.288, .297, a0, a0 + 2 * math.pi / cells - .024, 4), .2415, .2535, GLOW, "glow")


def chassis(n: int) -> list[tuple[float, float]]:
    a1 = math.acos(.125 / .30)
    front = [(.30 * math.cos(-a1 + 2 * a1 * i / n), .30 * math.sin(-a1 + 2 * a1 * i / n)) for i in range(n + 1)]
    back = [(.30 * math.cos(math.pi - a1 + 2 * a1 * i / n), .30 * math.sin(math.pi - a1 + 2 * a1 * i / n))
            for i in range(n + 1)]
    return front + [(.125, .19), (-.125, .19)] + back + [(-.125, -.19), (.125, -.19)]


def robot_far(m: Model) -> None:
    body = 12
    m.prism(chassis(6), .045, .24, INK, "paint")
    for side in (-1, 1):
        m.cylinder((0., side * .235, .1), "Y", .088, .064, BLACK, "rubber", 6)
    m.prism(sector(.288, .318, -1., 1., 4), .065, .165, ORANGE, "plastic")
    m.box((-.3172, -.052, .186), (-.296, .052, .226), INK, "paint")
    m.cylinder((0., 0., .2475), "Z", .297, .015, GLOW, "glow", body)
    m.cylinder((0., 0., .2925), "Z", .292, .075, TEAL, "paint", body)
    m.cylinder((0., 0., .365), "Z", .285, .07, SHELL, "plastic", body)
    m.cylinder((0., 0., .4225), "Z", .281, .045, DARK, "paint", body)
    m.cylinder((0., 0., .4565), "Z", .27, .023, SHELL, "plastic", body)
    m.cylinder((0., 0., .472), "Z", .205, .008, INK, "paint", 8)
    m.prism([(.248, 0.), (.135, .1), (.095, .1), (.19, 0.), (.095, -.1), (.135, -.1)], .468, .484, GLOW, "glow")
    m.cylinder((-.12, .13, .49), "Z", .022, .03, "#d0342c", "plastic", 6)
    m.box((.245, -.06, .28), (.3, .06, .36), INK, "paint")
    m.cylinder((.302, 0., .32), "X", .031, .008, GLOW, "glow", 6)
    m.cylinder((-.05, 0., .54), "Z", .038, .13, DARK, "metal", 6)
    m.cylinder((-.05, 0., .615), "Z", .1, .03, INK, "paint", 8)
    m.cylinder((-.05, 0., .667), "Z", .09, .074, "#9fc7d6", "clear", 8, top=.08)
    m.cylinder((-.19, .15, .675), "Z", .0035, .35, CHROME, "metal", 4)
    m.box((-.198, .142, .847), (-.182, .158, .863), AMBER, "glow")


def robot(m: Model, w: float, d: float, h: float) -> None:
    if m.far:
        robot_far(m)
        return
    round_ = m.seg(192, 40)
    m.prism(chassis(m.seg(48, 12)), .045, .24, INK, "paint", bevel=.01)
    m.cylinder((0., 0., .0375), "Z", .262, .015, "#0f1a22", "paint", round_)
    m.prism(sector(.288, .316, -1., 1., m.seg(64, 14)), .065, .165, ORANGE, "plastic", bevel=.006)
    m.prism(sector(.31, .318, -.95, .95, m.seg(64, 14)), .1, .128, RUBBER, "rubber")
    m.prism(sector(.288, .312, math.pi - .95, math.pi + .95, m.seg(56, 10)), .065, .155, RUBBER, "rubber", bevel=.006)
    for side in (-1, 1):
        drive(m, side)
        fender(m, side)
    for x in (-.21, .21):
        m.cylinder((x, 0., .05), "Z", .034, .03, DARK, "metal", m.seg(32, 10), bevel=.004)
        m.sphere((x, 0., .026), .026, BLACK, "rubber", m.seg(28, 8))
        if m.hero:
            m.box((x - .006, -.03, .03), (x + .006, .03, .036), FRAME, "metal")
            for y in (-.025, .025):
                m.cylinder((x, y, .041), "Z", .004, .01, ZINC, "metal", 8)
    for y in (.12, -.2):
        m.box((-.026, y - .013, .012), (.026, y + .013, .03), PANEL, "plastic")
        m.box((-.02, y - .007, .004), (.02, y + .007, .013), BRASS, "metal", bevel=.002)
    led_ring(m, round_)
    m.cylinder((0., 0., .2925), "Z", .281, .075, "#14212a", "paint", round_)
    gap = .024 if m.hero else .0
    for k in range(4):
        a0 = -math.pi / 4 + k * math.pi / 2 + gap / 2
        m.prism(sector(.27, .292, a0, a0 + math.pi / 2 - gap, m.seg(40, 10)), .255, .33, TEAL, "paint", bevel=.006)
    for side in (-1, 1):
        flank = Side(Vector((0., side * .297, 0.)), Vector((side * -1., 0., 0.)), AXES["Z"], Vector((0., side, 0.)), .07)
        if m.hero:
            m.louvres(flank, -.055, .262, .055, .322, 0., 4, FRAME, "#2b3a44")
        else:
            m.plate(flank, -.055, .262, .055, .322, 0., .008, FRAME, "paint")
    for side in (-1, 1):
        a = side * .42
        out = Vector((math.cos(a), math.sin(a), 0.))
        m.cylinder(Vector((.288 * math.cos(a), .288 * math.sin(a), .29)), out, .02, .014, DARK, "metal", m.seg(24, 10))
        m.cylinder(Vector((.296 * math.cos(a), .296 * math.sin(a), .29)), out, .015, .006, WHITE, "glow", m.seg(24, 10))
    m.cylinder((0., 0., .365), "Z", .274, .07, PANEL, "paint", round_)
    gap = .03 if m.hero else 0.
    for k in range(4):
        a0 = math.pi / 4 + k * math.pi / 2 + gap / 2
        m.prism(sector(.2, .285, a0, a0 + math.pi / 2 - gap, m.seg(40, 10)), .33, .40, SHELL, "plastic", bevel=.008)
    if m.hero:
        for k in range(5):
            z = .348 + k * .01
            m.box((-.292, -.045, z), (-.282, .045, z + .004), BLACK, "paint")
    m.cylinder((0., 0., .4225), "Z", .276, .045, DARK, "paint", round_)
    for i in range(12):
        a = i * math.pi / 6
        out = Vector((math.cos(a), math.sin(a), 0.))
        m.cylinder(out * .281 + Vector((0., 0., .4225)), out, .021, .016, FRAME, "metal", m.seg(24, 10))
        m.cylinder(out * .291 + Vector((0., 0., .4225)), out, .015, .004, "#8b98a3", "metal", m.seg(24, 10))
        if m.hero:
            for r in (.0115, .0075):
                m.cylinder(out * .2932 + Vector((0., 0., .4225)), out, r, .0006, "#5d6a74", "metal", 20)
            m.cylinder(out * .2935 + Vector((0., 0., .4225)), out, .004, .002, BLACK, "plastic", 10)
    m.cylinder((0., 0., .4565), "Z", .27, .023, SHELL, "plastic", round_, bevel=.008)
    if m.hero:
        for k in range(8):
            a = k * math.pi / 4 + math.pi / 8
            m.bolt(Vector((.252 * math.cos(a), .252 * math.sin(a), .468)), AXES["Z"], BOLT, .5)
    for start in (math.pi / 2, -math.pi / 2):
        m.prism(sector(.05, .205, start + .015, start + math.pi - .015, m.seg(48, 12)), .468, .476, INK, "paint")
    m.prism([(.248, 0.), (.135, .1), (.095, .1), (.19, 0.), (.095, -.1), (.135, -.1)], .468, .484, GLOW, "glow")
    for i, color in enumerate((GLOW, AMBER, WHITE)):
        m.cylinder((-.17, -.075 + i * .03, .479), "Z", .0075, .006, color, "glow", m.seg(16, 8))
        if m.hero:
            m.cylinder((-.17, -.075 + i * .03, .4765), "Z", .0098, .002, FRAME, "metal", 16)
    m.cylinder((-.12, .13, .482), "Z", .03, .012, "#e3b52b", "plastic", m.seg(32, 12))
    m.cylinder((-.12, .13, .4965), "Z", .022, .017, "#d0342c", "plastic", m.seg(32, 12), top=.019)
    if m.hero:
        for k in range(12):
            a = k * math.pi / 6
            m.box((-.12 + .0205 * math.cos(a) - .0015, .13 + .0205 * math.sin(a) - .0015, .503),
                  (-.12 + .0205 * math.cos(a) + .0015, .13 + .0205 * math.sin(a) + .0015, .5055), "#a72a24", "plastic")
    m.cylinder((-.05, 0., .538), "Z", .038, .124, DARK, "metal", m.seg(32, 12))
    for z in (.5, .585):
        m.cylinder((-.05, 0., z), "Z", .045, .01, FRAME, "metal", m.seg(32, 12), bevel=.002)
        if m.hero:
            for k in range(6):
                a = k * math.pi / 3 + .2
                m.bolt(Vector((-.05 + .045 * math.cos(a), .045 * math.sin(a), z)), Vector((math.cos(a), math.sin(a), 0.)),
                       BOLT, .4)
    if m.hero:
        m.tube([(-.165, -.11, .496), (-.13, -.07, .5), (-.1, -.04, .54), (-.083, -.025, .57)], .0055, BLACK,
               "rubber", 10)
    m.box((-.18, -.125, .476), (-.15, -.095, .49), FRAME, "plastic", bevel=m.pick(.002, 0.))
    m.cylinder((-.05, 0., .615), "Z", .1, .03, INK, "paint", m.seg(64, 20), bevel=.008)
    m.cylinder((-.05, 0., .632), "Z", .102, .006, GLOW, "glow", m.seg(64, 20))
    m.cylinder((-.05, 0., .66), "Z", .09, .06, "#9fc7d6", "clear", m.seg(64, 20), top=.08)
    m.cylinder((-.05, 0., .658), "Z", .055, .048, "#24323c", "metal", m.seg(40, 14))
    m.box((-.0, -.018, .646), (.008, .018, .668), GLOW, "glow")
    if m.hero:
        m.block((.05, .004, .04), Matrix.Translation((-.06, 0., .658)) @ Matrix.Rotation(.6, 4, "Z"), CHROME, "metal")
        for y in (-.035, .035):
            m.cylinder((-.05, y, .64), "Z", .006, .02, BRASS, "metal", 8)
        m.box((-.09, -.03, .634), (-.02, .03, .64), "#2f6b4f", "plastic")
        for k in range(24):
            a = k * math.pi / 12
            m.box((-.05 + .07 * math.cos(a) - .002, .07 * math.sin(a) - .002, .634),
                  (-.05 + .07 * math.cos(a) + .002, .07 * math.sin(a) + .002, .638), "#3a4954", "metal")
    m.cylinder((-.05, 0., .697), "Z", .081, .014, INK, "paint", m.seg(64, 20), bevel=.004)
    if m.hero:
        for k in range(6):
            a = k * math.pi / 3
            m.bolt(Vector((-.05 + .062 * math.cos(a), .062 * math.sin(a), .704)), AXES["Z"], BOLT, .45)
    m.cylinder((-.19, .15, .488), "Z", .013, .024, DARK, "metal", 12)
    m.cylinder((-.19, .15, .675), "Z", .0035, .35, CHROME, "metal", 8)
    m.sphere((-.19, .15, .855), .008, AMBER, "glow", 12)
    m.box((.245, -.06, .28), (.3, .06, .36), INK, "paint", bevel=.008)
    m.box((.26, -.058, .356), (.312, .058, .362), FRAME, "paint")
    for side in (-1, 1):
        y0, y1 = sorted((side * .052, side * .058))
        m.box((.29, y0, .3), (.312, y1, .362), FRAME, "paint")
    m.cylinder((.299, 0., .32), "X", .028, .018, FRAME, "metal", m.seg(48, 16))
    m.cylinder((.298, 0., .32), "X", .031, .004, GLOW, "glow", m.seg(48, 16))
    m.cylinder((.308, 0., .32), "X", .022, .006, "#1d3a4a", "glass", m.seg(48, 16))
    if m.hero:
        m.cylinder((.311, 0., .32), "X", .009, .002, "#3d6f86", "glass", 16)
        for r in (.0185, .0145):
            m.cylinder((.3105, 0., .32), "X", r, .0012, "#2b3a44", "metal", 32)
        for y in (-.045, .045):
            m.cylinder((.302, y, .345), "X", .006, .006, "#5a1f1f", "glass", 10)
        for y in (-.045, .045):
            for z in (.29, .35):
                m.bolt(Vector((.3, y, z)), AXES["X"], BOLT, .4)
    charging_shoe(m)
    m.cylinder((-.289, 0., .37), "X", .02, .014, AMBER, "glow", m.seg(24, 10))
    if m.hero:
        for a in (-.75, -.35, .35, .75):
            out = Vector((math.cos(a), math.sin(a), 0.))
            m.cylinder(out * .3175 + Vector((0., 0., .145)), out, .0055, .004, DARK, "metal", 8)
    handle(m)
    hatch(m)
    glands(m)
    bumper_mounts(m)
    fasteners(m)
    m.solid((-.318, -.225, 0.), (.318, .225, .71))
    m.solid((-.225, -.297, 0.), (.225, .297, .71))


SPECS = (Spec("robot", "robot", "robot", (.64, .64, .87), robot, None, "robot", "standard", radius=.32, dirt=.07),)
