"""Steel lockers."""
from __future__ import annotations

import math

from mathutils import Matrix, Vector

from minimac_kit import (AMBER, BLACK, BRASS, CHROME, INK, RUBBER, SLATE, SLATE_DARK, WHITE, ZINC, Model, Side, Spec,
                         box_sides, shade)

SCHEMES = {
    "slate": (SLATE_DARK, (SLATE, AMBER, SLATE, SLATE), "#3a4f5f"),
    "olive": ("#55634a", ("#7f8f6a", "#7f8f6a", "#e3b52b", "#7f8f6a"), "#4a5640"),
    "teal": ("#2c4a52", ("#3e7a80", "#3e7a80", "#3e7a80", "#d9dfe2"), "#26414a"),
}
CARCASS = .012
SKIN = .016


def feet(m: Model, w: float, d: float) -> None:
    hw, hd = w / 2, d / 2
    m.box((-hw + .03, -hd + .03, 0.), (hw - .03, hd - .03, .085), RUBBER, "paint")
    for sx in (-1, 1):
        for sy in (-1, 1):
            c = Vector((sx * (hw - .045), sy * (hd - .045), 0.))
            m.cylinder(c + Vector((0., 0., .006)), "Z", .026, .012, BLACK, "rubber", m.seg(20, 8), bevel=.002)
            m.cylinder(c + Vector((0., 0., .03)), "Z", .009, .036, ZINC, "metal", m.seg(12, 6))
            m.cylinder(c + Vector((0., 0., .05)), "Z", .016, .01, shade(ZINC, .8), "metal", 6)


def plinth(m: Model, w: float, d: float, color: str) -> None:
    sides = box_sides(w, d, .085)
    for name in ("front", "back", "left", "right"):
        s = sides[name]
        m.side_panel(s, -s.half + .004, .012, s.half - .004, .085, .004, .014, color, "paint", .003, dents=2)
        if m.hero:
            m.hazard_band(s, -s.half + .06, .03, s.half - .06, .06, .004, max(4, round(2 * s.half / .09)))


def carcass(m: Model, w: float, d: float, h: float, body: str, top: str, slope: bool) -> None:
    hw, hd = w / 2, d / 2
    m.box((-hw + CARCASS, -hd + CARCASS, .085), (hw - CARCASS, hd - CARCASS, h - .04), shade(body, .55), "paint")
    sides = box_sides(w, d, h)
    for name in ("left", "right"):
        s = sides[name]
        mid = 0.
        for u0, u1 in ((-s.half + .02, mid - .004), (mid + .004, s.half - .02)):
            m.side_panel(s, u0, .09, u1, h - .045, .002, .012, body, "paint", .004, dents=1)
            if m.hero:
                for k in range(7):
                    v = .14 + k * (h - .26) / 6
                    m.rivet(s.at(u0 + .012, v, .0037), s.n)
                    m.rivet(s.at(u1 - .012, v, .0037), s.n)
                m.side_panel(s, u0 + .04, .2, u1 - .04, h - .2, .0, .002, shade(body, 1.05), "paint", .002, dents=0)
        m.plate(s, -.004, .09, .004, h - .045, .0, .003, shade(body, .8), "metal")
    if slope:
        rise = .07
        m.prism([(-hd + .001, h - .04 - rise), (hd - .001, h - .04 - rise), (hd - .001, h - .001), (-hd + .001, h - .04)],
                -hw + .001, hw - .001, top, "paint", axis="X", bevel=m.pick(.004, .002))
        m.box((-hw + .004, -hd + .004, h - .04 - rise - .02), (hw - .004, hd - .004, h - .04 - rise), top, "paint")
    else:
        m.box((-hw, -hd, h - .04), (hw, hd, h), top, "paint", bevel=.008)
        if m.hero:
            for x in (-hw + .1, 0., hw - .1):
                m.box((x - .03, -hd + .02, h - .001), (x + .03, hd - .02, h), shade(top, .85), "paint")


def handle_span(v0: float, v1: float) -> tuple[float, float]:
    tall = v1 - v0
    return v0 + min(.64, tall * .45), min(.28, tall * .3)


def door(m: Model, s: Side, u0: float, u1: float, v0: float, v1: float, color: str, number: str, hasp: bool,
         ajar: float = 0.) -> None:
    cu = (u0 + u1) / 2
    tall = v1 - v0
    if ajar > 0:
        door_ajar(m, s, u0, u1, v0, v1, color, number, ajar)
        return
    m.side_panel(s, u0, v0, u1, v1, CARCASS, CARCASS + SKIN, color, "paint", .005, dents=2)
    if m.hero:
        m.side_panel(s, u0 + .035, v0 + .05, u1 - .035, v1 - .05, CARCASS - .0015, CARCASS, shade(color, 1.06), "paint",
                     .003, dents=1)
    hu = u1 - .05
    grille = min(.16, tall * .25)
    m.louvres(s, u0 + .035, v1 - .12 - grille, hu - .035, v1 - .12, CARCASS - .0005, max(3, round(grille / .027)),
              color, "#2b3a44")
    if tall > .8:
        m.louvres(s, u0 + .035, v0 + .08, hu - .035, v0 + .2, CARCASS - .0005, 4, color, "#2b3a44")
    hv, length = handle_span(v0, v1)
    m.plate(s, hu - .022, hv - length / 2, hu + .022, hv + length / 2, CARCASS - .004, CARCASS, "#9aa7af", "metal",
            m.pick(.002, 0.))
    m.plate(s, hu - .012, hv - length * .29, hu + .012, hv + length * .21, CARCASS - .006, CARCASS - .004, CHROME,
            "metal", m.pick(.0015, 0.))
    lock = hv + length / 2 - .035
    if m.hero:
        if not hasp:
            m.cylinder(s.at(hu, lock, CARCASS - .0055), s.n, .008, .003, BRASS, "metal", 14)
            m.plate(s, hu - .0015, lock - .005, hu + .0015, lock + .005, CARCASS - .0072, CARCASS - .0068, BLACK,
                    "metal")
        for v in (hv - length / 2 + .02, hv + length / 2 - .012):
            m.screw(s.at(hu, v, CARCASS - .004), s.n)
        for k in range(3):
            v = v0 + .12 + k * (tall - .24) / 2
            m.hinge(s, u0 + .03, v - .045, v + .045, CARCASS, "#8a9aa6", knuckles=3, radius=.0055)
    if hasp and m.hero:
        padlock(m, s, hu, lock)
    m.label_plate(s, cu - .045, v1 - .095, cu + .045, v1 - .045, CARCASS, WHITE, INK, 1, "rivet", len(number))
    m.digits(s, cu - .016, v1 - .086, number, .032, CARCASS - .0015, INK)


def padlock(m: Model, s: Side, u: float, v: float) -> None:
    m.plate(s, u - .016, v - .012, u + .016, v + .012, CARCASS - .0075, CARCASS - .0045, "#b8902f", "metal", .002)
    m.cylinder(s.at(u, v + .018, CARCASS - .006), s.u, .004, .022, CHROME, "metal", 10)
    for du in (-.011, .011):
        m.cylinder(s.at(u + du, v + .012, CARCASS - .006), s.v, .0035, .012, CHROME, "metal", 10)
    m.cylinder(s.at(u, v - .004, CARCASS - .0077), s.n, .003, .0008, BLACK, "metal", 10)


def door_ajar(m: Model, s: Side, u0: float, u1: float, v0: float, v1: float, color: str, number: str,
              angle: float) -> None:
    hinge_depth = .044
    m.side_panel(s, u0, v0, u1, v1, hinge_depth + .02, hinge_depth + .03, "#121a20", "paint", .002, dents=0)
    for a0, a1 in ((u0, u0 + .012), (u1 - .012, u1)):
        m.side_panel(s, a0, v0, a1, v1, CARCASS, hinge_depth + .02, shade(color, .6), "paint", .002, dents=0)
    m.side_panel(s, u0, v1 - .012, u1, v1, CARCASS, hinge_depth + .02, shade(color, .6), "paint", .002, dents=0)
    if m.hero:
        shelf = v1 - min(.32, (v1 - v0) * .3)
        m.side_panel(s, u0 + .03, shelf - .02, u1 - .03, shelf, hinge_depth, hinge_depth + .02, "#2b3a44", "metal", .002,
                     dents=0)
        m.cylinder(s.at((u0 + u1) / 2, shelf - .08, hinge_depth + .005), s.n, .006, .03, CHROME, "metal", 10)
        m.plate(s, u0 + .05, v0 + .3, u1 - .05, v0 + .32, hinge_depth + .01, hinge_depth + .02, "#2b3a44", "metal")
    width = u1 - u0 - .006
    angle = min(angle, math.asin((hinge_depth - .012) / width))
    pivot = s.at(u0 + .003, (v0 + v1) / 2, hinge_depth)
    frame = Matrix((s.u, s.v, s.n)).transposed().to_4x4()
    turn = Matrix.Translation(pivot) @ frame @ Matrix.Rotation(-angle, 4, "Y")
    leaf = turn @ Matrix.Translation((width / 2, 0., -SKIN / 2))
    m.block((width, v1 - v0 - .006, SKIN), leaf, color, "paint", bevel=m.pick(.004, .002))
    if m.hero:
        m.block((width - .07, v1 - v0 - .1, .0015), leaf @ Matrix.Translation((0., 0., SKIN / 2 + .00075)),
                shade(color, 1.06), "paint", bevel=.001)
        for k in range(3):
            v = -(v1 - v0) / 2 + .12 + k * (v1 - v0 - .24) / 2
            m.cylinder(turn @ Vector((0., v, .002)), s.v, .0055, .09, "#8a9aa6", "metal", 12)
    hv, length = handle_span(v0, v1)
    m.block((.024, length, .006), leaf @ Matrix.Translation((width / 2 - .05, hv - (v0 + v1) / 2, SKIN / 2 + .003)),
            "#9aa7af", "metal", bevel=m.pick(.0015, 0.))
    plate = leaf @ Matrix.Translation((0., (v1 - .075) - (v0 + v1) / 2, SKIN / 2 + .00075))
    m.block((.09, .05, .0015), plate, WHITE, "label")
    if m.hero:
        for k in range(len(number)):
            m.block((.012, .026, .0012), plate @ Matrix.Translation((-.008 + k * .018, 0., .0013)), INK, "label")


def locker(m: Model, w: float, d: float, h: float, scheme: str = "slate", columns: int = 3, tiers: int = 1,
           back: bool = True, slope: bool = False, ajar: int = -1, start: int = 1) -> None:
    body, doors, top = SCHEMES[scheme]
    feet(m, w, d)
    plinth(m, w, d, shade(body, .7))
    carcass(m, w, d, h, body, top, slope)
    sides = box_sides(w, d, h)
    gap = .01
    top_edge = h - (.12 if slope else .045)
    number = start
    for name in ("front", "back") if back else ("front",):
        s = sides[name]
        span = 2 * s.half - 2 * gap
        dw = (span - (columns - 1) * gap) / columns
        tier_h = (top_edge - .095 - (tiers - 1) * gap) / tiers
        for c in range(columns):
            u0 = -s.half + gap + c * (dw + gap)
            for t in range(tiers):
                v0 = .095 + t * (tier_h + gap)
                index = c * tiers + t
                door(m, s, u0, u0 + dw, v0, v0 + tier_h, doors[index % len(doors)], f"{number:02d}",
                     hasp=index % 3 == 1, ajar=.11 if (name == "front" and index == ajar) else 0.)
                number += 1
        for c in range(1, columns):
            u = -s.half + gap + c * (dw + gap) - gap / 2
            m.plate(s, u - gap / 2, .09, u + gap / 2, top_edge, CARCASS, CARCASS + .004, shade(body, .8), "paint")
    if not back:
        s = sides["back"]
        m.side_panel(s, -s.half + .01, .09, s.half - .01, h - .045, .002, .012, body, "paint", .004, dents=2)
        if m.hero:
            for k in range(4):
                v = .25 + k * (h - .5) / 3
                m.side_panel(s, -s.half + .05, v - .015, s.half - .05, v + .015, .0, .002, shade(body, 1.08), "paint",
                             .002, dents=0)


SIZE = (1.06, 1.06)
SPECS = (
    Spec("steel_locker", "obstacle", "warehouse", (*SIZE, 1.46), locker, "locker", "steel_locker", "island_three"),
    Spec("locker_ajar", "obstacle", "workshop", (1.25, 1.25, .85), locker, "locker", "steel_locker", "wide_low_ajar",
         options=(("scheme", "olive"), ("ajar", 1), ("start", 11))),
    Spec("locker_personal", "obstacle", "office", (*SIZE, 1.18), locker, "locker", "steel_locker", "personal_two_tier",
         options=(("scheme", "teal"), ("columns", 4), ("tiers", 2), ("start", 21))),
    Spec("locker_low", "obstacle", "warehouse", (*SIZE, .94), locker, "locker", "steel_locker", "low_cube",
         options=(("columns", 3), ("tiers", 2), ("start", 41), ("scheme", "slate"))),
    Spec("locker_slope", "obstacle", "workshop", (1.4, 1.4, 1.12), locker, "locker", "steel_locker", "wide_sloped_top",
         options=(("scheme", "teal"), ("slope", True), ("columns", 4), ("start", 31))),
    Spec("locker_cube", "obstacle", "office", (*SIZE, .68), locker, "locker", "steel_locker", "low_two_column",
         options=(("scheme", "olive"), ("columns", 2), ("start", 51))),
)
