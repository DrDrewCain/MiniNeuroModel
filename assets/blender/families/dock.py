"""Charging dock."""
from __future__ import annotations

import math

from mathutils import Matrix, Vector

from minimac_kit import AMBER, AXES, BLACK, BRASS, CHROME, GLOW, GOLD, Model, Side, Spec, WHITE


PAD = "#1f2d36"
TOWER = "#25343e"
BOX = "#1d2a33"


def chevron(i: int) -> list[tuple[float, float]]:
    turn = Matrix.Rotation(math.pi / 4 + i * math.pi / 2, 4, "Z")
    pts = [(.265, 0.), (.315, .055), (.335, .055), (.288, 0.), (.335, -.055), (.315, -.055)]
    moved = [(turn @ Vector((x, y, 0.))).to_2d() for x, y in pts]
    return [(p.x, p.y) for p in moved]


def canopy(side: int) -> list[tuple[float, float]]:
    slab = [(side * .37, 1.0), (0., 1.215), (0., 1.26), (side * .37, 1.045)]
    return slab if side < 0 else list(reversed(slab))


def dock_far(m: Model) -> None:
    m.cylinder((0., 0., .01), "Z", .42, .02, PAD, "rubber", 24, top=.392)
    m.ring(.372, .39, .02, .027, GOLD, "glow", 16)
    for r0, r1 in ((.1, .14), (.18, .22)):
        m.ring(r0 + .012, r1 - .012, .02, .03, BRASS, "metal", 10)
    m.prism([(-.06, -.055), (.06, -.055), (.06, .02), (0., .075), (-.06, .02)], .02, .029, GLOW, "glow")
    for i in range(4):
        m.prism(chevron(i), .02, .028, GOLD, "glow")
    m.box((-.07, .29, .02), (.07, .36, .034), BOX, "paint")
    for side in (-1, 1):
        m.prism(canopy(side), -.165, .165, GOLD, "paint", axis="Y")
        m.box((-.35, side * .165 - .012, 1.0), (.35, side * .165 + .012, 1.025), GLOW, "glow")
    m.box((-.03, -.17, 1.215), (.03, .17, 1.262), GLOW, "glow")
    m.box((.15, -.045, 1.09), (.23, .045, 1.27), TOWER, "paint")


def dock(m: Model, w: float, d: float, h: float) -> None:
    if m.far:
        dock_far(m)
        return
    round_ = m.seg(192, 56)
    m.cylinder((0., 0., .01), "Z", .42, .02, PAD, "rubber", round_, top=.392)
    m.cylinder((0., 0., .022), "Z", .392, .004, "#25343e", "rubber", round_)
    m.ring(.372, .39, .024, .027, GOLD, "glow", round_)
    for r0, r1 in ((.1, .14), (.18, .22)):
        m.ring(r0, r1, .024, .027, "#141d24", "plastic", round_)
        m.ring(r0 + .012, r1 - .012, .027, .03, BRASS, "metal", round_)
    m.prism([(-.06, -.055), (.06, -.055), (.06, .02), (0., .075), (-.06, .02)], .024, .029, GLOW, "glow")
    for i in range(4):
        m.prism(chevron(i), .024, .028, GOLD, "glow")
    for k in range(12):
        a = k * math.pi / 6
        m.cylinder((.355 * math.cos(a), .355 * math.sin(a), .026), "Z", .007, .004, GLOW, "glow", m.seg(12, 8))
    if m.hero:
        for k in range(48):
            a = k * math.pi / 24
            if min(abs(math.remainder(a - math.pi / 4 - j * math.pi / 2, math.tau)) for j in range(4)) < .22:
                continue
            m.block((.03, .006, .003), Matrix.Translation((.3 * math.cos(a), .3 * math.sin(a), .0255))
                    @ Matrix.Rotation(a, 4, "Z"), "#2c3d48", "rubber")
    m.box((-.07, .29, .024), (.07, .36, .034), BOX, "paint", bevel=.003)
    m.cylinder((0., .37, .026), "Y", .008, .02, BLACK, "rubber", m.seg(16, 10))
    m.cylinder((0., .385, .025), "Z", .016, .006, "#2c3d48", "metal", 12)
    if m.hero:
        for x in (-.05, .05):
            m.cylinder((x, .3, .0345), "Z", .005, .002, CHROME, "metal", 6)
        m.box((-.03, .305, .034), (.03, .32, .0345), WHITE, "label")
    for side in (-1, 1):
        m.prism(canopy(side), -.165, .165, GOLD, "paint", axis="Y", bevel=m.pick(.004, 0.))
        m.box((-.35, side * .165 - .012, 1.0), (.35, side * .165 + .012, 1.025), GLOW, "glow")
        if m.hero:
            for k in range(1, 4):
                x = side * .37 * k / 4
                z = 1.045 + (1.215 - 1.0) * (1 - k / 4)
                m.box((x - .006, -.165, z), (x + .006, .165, z + .008), "#c99a33", "metal")
    m.box((-.03, -.17, 1.215), (.03, .17, 1.262), GLOW, "glow")
    m.box((.15, -.045, 1.09), (.23, .045, 1.27), TOWER, "paint", bevel=.006)
    front = Side(Vector((0., -.045, 0.)), AXES["X"], AXES["Z"], Vector((0., -1., 0.)), .04)
    for i, color in enumerate((GLOW, GLOW, AMBER)):
        m.stud(front, .19, 1.235 - i * .025, 0., .006, .004, color, "glow", m.seg(12, 8))
    if m.hero:
        for k in range(3):
            m.plate(front, .165, 1.11 + k * .02, .215, 1.12 + k * .02, -.002, .0, BLACK, "paint")
        m.tube([(.19, .045, 1.24), (.19, .12, 1.25), (.05, .15, 1.255), (.0, .15, 1.262)], .008, BLACK, "rubber", 8)
        dock_detail(m)


def dock_detail(m: Model) -> None:
    for r, count in ((.16, 48), (.245, 84)):
        for k in range(count):
            a = 2 * math.pi * k / count
            if r > .2 and min(abs(math.remainder(a - math.pi / 4 - j * math.pi / 2, math.tau)) for j in range(4)) < .2:
                continue
            m.cylinder((r * math.cos(a), r * math.sin(a), .025), "Z", .0048, .002, "#2c3d48", "rubber", 10)
    for r in (.12, .2):
        count = 24 if r < .15 else 36
        for k in range(count):
            a = 2 * math.pi * (k + .5) / count
            m.cylinder((r * math.cos(a), r * math.sin(a), .0315), "Z", .0038, .003, "#d9b25a", "metal", 12, top=.003)
    for k in range(24):
        a = 2 * math.pi * (k + .5) / 24
        m.cylinder((.4 * math.cos(a), .4 * math.sin(a), .0132), Vector((math.cos(a), math.sin(a), 2.6)).normalized(),
                   .0048, .0016, "#5b656c", "metal", 6)
    for side in (-1, 1):
        for k in range(9):
            x = side * (.03 + k * .037)
            z = 1.215 - (1.215 - 1.0) * abs(x) / .37 + .045
            m.cylinder((x, side * .0, z + .0005), Vector((side * .215 / .37, 0., 1.)).normalized(), .0035, .0015,
                       "#5b656c", "metal", 8)
        for y in (-.165, .165):
            m.box((side * .37 - .004, y - .004, 1.0), (side * .37 + .0, y + .004, 1.045), "#1d2a33", "metal")
        for k in range(6):
            x = side * (.06 + k * .055)
            z = 1.215 - (1.215 - 1.0) * abs(x) / .37
            m.cylinder((x, 0., z - .002), "Z", .009, .006, "#1d2a33", "metal", 16)
            m.cylinder((x, 0., z - .0055), "Z", .006, .002, "#3d6f86", "glass", 16)
    back = Side(Vector((0., .045, 0.)), -AXES["X"], AXES["Z"], Vector((0., 1., 0.)), .04)
    m.louvres(back, -.225, 1.12, -.155, 1.2, 0., 4, "#1d2a33", "#2b3a44")
    for x in (.158, .222):
        for z in (1.098, 1.262):
            m.cylinder((x, -.0455, z), "Y", .0035, .002, "#9aa7af", "metal", 8)


SPECS = (Spec("dock", "dock", "dock", (.84, .84, 1.27), dock, None, "dock", "standard", radius=.42, dirt=0.),)
