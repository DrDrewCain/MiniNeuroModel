"""Plastic tote stacks."""
from __future__ import annotations

import math

from mathutils import Vector

from minimac_kit import BLACK, INK, RUBBER, WHITE, ZINC, Model, Side, Spec, box_sides, pallet, shade

PALETTES = {
    "blue": ("#3f7f9a", "#58707f", "#3f7f9a", "#e9a04e"),
    "green": ("#5d7d4a", "#58707f", "#5d7d4a", "#e3b52b"),
    "grey": ("#58707f", "#6b7f8c", "#58707f", "#3f7f9a"),
    "orange": ("#e9a04e", "#e9a04e", "#58707f", "#e9a04e"),
}
HOLE = "#141c22"
FOOT = .018
RIM = .03
LID = .022


def shifted(side: Side, offset: Vector) -> Side:
    return Side(side.origin + offset, side.u, side.v, side.n, side.half)


def ribs(m: Model, s: Side, top: float, color: str, dark: str) -> None:
    span = 2 * s.half
    for u0, u1 in ((-s.half + .004, -s.half + .034), (s.half - .034, s.half - .004)):
        m.plate(s, u0, FOOT + .004, u1, top - .002, .003, .012, dark, "plastic", m.pick(.004, 0.))
    count = max(2, round(span / m.pick(.075, .11)))
    for k in range(1, count):
        u = -s.half + span * k / count
        m.plate(s, u - .008, FOOT + .01, u + .008, top - .004, .005, .012, color, "plastic", m.pick(.003, 0.))
    if m.hero:
        for f in (.3, .55, .8):
            mid = FOOT + (top - FOOT) * f
            m.plate(s, -s.half + .034, mid - .006, s.half - .034, mid + .006, .006, .012, color, "plastic", .003)
        for k in range(count):
            u = -s.half + span * (k + .5) / count
            m.plate(s, u - .012, FOOT + .006, u + .012, FOOT + .02, .008, .012, shade(color, .82), "plastic", .002)


def handle_hole(m: Model, s: Side, top: float, dark: str) -> None:
    v1 = top - .022
    v0 = v1 - .05
    m.plate(s, -.085, v0 - .012, .085, v1 + .01, .004, .012, dark, "plastic", m.pick(.006, 0.))
    m.plate(s, -.065, v0, .065, v1, .0035, .0045, HOLE, "plastic", m.pick(.004, 0.))
    if m.hero:
        m.plate(s, -.06, v1 - .012, .06, v1 - .003, .0028, .0036, shade(dark, 1.15), "plastic", .002)
        for u in (-.075, .075):
            m.cylinder(s.at(u, v0 + .02, .004), s.n, .0035, .0012, shade(dark, .7), "plastic", 10)


def label_holder(m: Model, s: Side, top: float, dark: str, seed: int) -> None:
    v0, v1 = FOOT + .05, min(top - .1, FOOT + .16)
    if v1 - v0 < .05:
        return
    u0, u1 = -s.half + .06, -s.half + .06 + min(.2, s.half)
    m.plate(s, u0, v0, u1, v1, .004, .012, dark, "plastic", m.pick(.003, 0.))
    m.plate(s, u0 + .008, v0 + .008, u1 - .008, v1 - .014, .0032, .0042, WHITE, "label")
    if not m.hero:
        return
    for k in range(3):
        m.plate(s, u0 + .016, v1 - .03 - k * .014, u1 - .04 - k * .02, v1 - .026 - k * .014, .0028, .0032, INK, "label")
    for k in range(18):
        width = .0012 if (k * 7 + seed) % 3 else .0026
        u = u0 + .016 + k * .0042
        m.plate(s, u, v0 + .012, u + width, v0 + .03, .0028, .0032, INK, "label")
    m.plate(s, u0 + .004, v1 - .012, u1 - .004, v1 - .006, .0025, .004, shade(dark, 1.2), "clear")


def latch(m: Model, s: Side, top: float, color: str) -> None:
    for u in (-.13, .13):
        m.plate(s, u - .022, top - .055, u + .022, top - .012, .002, .012, color, "plastic", m.pick(.003, 0.))
        if m.hero:
            m.plate(s, u - .014, top - .05, u + .014, top - .042, .0012, .002, shade(color, .7), "plastic", .001)
            m.cylinder(s.at(u, top - .03, .0016), s.n, .004, .0012, ZINC, "metal", 10)


def lid(m: Model, x: float, y: float, tw: float, td: float, z: float, color: str, flaps: bool) -> None:
    hw, hd = tw / 2, td / 2
    dark = shade(color, .8)
    top = z + (LID - .008 if m.hero else LID)
    if not flaps:
        m.box((x - hw + .003, y - hd + .003, z), (x + hw - .003, y + hd - .003, top), color, "plastic",
              bevel=m.pick(.006, .003))
    else:
        for y0, y1 in ((y - hd + .003, y - .002), (y + .002, y + hd - .003)):
            m.box((x - hw + .003, y0, z), (x + hw - .003, y1, top), color, "plastic", bevel=m.pick(.005, .002))
    if not m.hero:
        return
    for k in range(5):
        xx = x - hw + .05 + k * (tw - .1) / 4
        for y0, y1 in ((y - hd + .03, y - .02), (y + .02, y + hd - .03)):
            m.box((xx - .006, y0, top), (xx + .006, y1, top + .005), dark, "plastic", bevel=.0015)
    for y0 in (y - hd + .03, y + .02):
        for yy in (y0, y0 + hd - .05 - .012):
            m.box((x - hw + .04, yy, top), (x + hw - .04, yy + .012, top + .005), dark, "plastic", bevel=.0015)
    for sx in (-1, 1):
        for sy in (-1, 1):
            m.box((x + sx * (hw - .03) - .018, y + sy * (hd - .03) - .018, top),
                  (x + sx * (hw - .03) + .018, y + sy * (hd - .03) + .018, top + .008), shade(color, .9), "plastic",
                  bevel=.003)
    if flaps:
        teeth = 9
        for k in range(teeth):
            xx = x - hw + .06 + k * (tw - .12) / (teeth - 1)
            dy = .004 if k % 2 else -.004
            m.box((xx - .012, y + dy - .006, top - .004), (xx + .012, y + dy + .006, top + .004), dark, "plastic",
                  bevel=.0015)
        for sy in (-1, 1):
            for k in range(6):
                xx = x - hw + .05 + k * (tw - .1) / 5
                m.cylinder((xx, y + sy * (hd - .006), z + .007), "X", .006, .04, dark, "plastic", 14)
        for xx in (x - .03, x + .03):
            m.cylinder((xx, y, top), "Z", .004, .002, HOLE, "plastic", 10)
    else:
        m.box((x - .09, y - hd + .06, top), (x + .09, y - hd + .1, top + .003), WHITE, "label")


def open_inside(m: Model, x: float, y: float, tw: float, td: float, z0: float, z1: float, color: str, seed: int) -> None:
    hw, hd = tw / 2, td / 2
    wall = .022
    dark = shade(color, .62)
    m.box((x - hw + .012, y - hd + .012, z0), (x + hw - .012, y + hd - .012, z0 + .03), color, "plastic")
    for lo, hi in (((x - hw + .012, y - hd + .012), (x + hw - .012, y - hd + wall)),
                   ((x - hw + .012, y + hd - wall), (x + hw - .012, y + hd - .012)),
                   ((x - hw + .012, y - hd + wall), (x - hw + wall, y + hd - wall)),
                   ((x + hw - wall, y - hd + wall), (x + hw - .012, y + hd - wall))):
        m.box((lo[0], lo[1], z0 + .03), (hi[0], hi[1], z1), color, "plastic")
    m.box((x - hw + wall, y - hd + wall, z0 + .03), (x + hw - wall, y + hd - wall, z0 + .034), dark, "plastic")
    if m.hero:
        for i in range(6):
            for j in range(4):
                m.cylinder((x - hw + .07 + i * (tw - .14) / 5, y - hd + .07 + j * (td - .14) / 3, z0 + .0342), "Z",
                           .006, .0006, HOLE, "plastic", 12)
        for k in range(1, 4):
            xx = x - hw + wall + k * (tw - 2 * wall) / 4
            m.box((xx - .005, y - hd + wall, z0 + .034), (xx + .005, y + hd - wall, z0 + .04), dark, "plastic")
    fill = (z1 - z0) * .5
    m.lumpy((x - hw + wall + .01, y - hd + wall + .01, z0 + .034), (x + hw - wall - .01, y + hd - wall - .01, z0 + fill),
            ("#9aa7af" if seed % 2 else "#b98b55"), "metal" if seed % 2 else "cardboard", m.seg(10, 3), .02, seed,
            top=.55)


def tote(m: Model, x: float, y: float, z0: float, tw: float, td: float, th: float, color: str, exterior: set[str],
         cover: str, seed: int) -> None:
    hw, hd = tw / 2, td / 2
    dark = shade(color, .78)
    covered = cover in ("lid", "flaps")
    top = th - (LID if covered else 0.)
    m.box((x - hw + .02, y - hd + .02, z0), (x + hw - .02, y + hd - .02, z0 + FOOT), shade(color, .6), "plastic")
    if cover == "open":
        open_inside(m, x, y, tw, td, z0 + FOOT, z0 + top - RIM, color, seed)
    else:
        m.box((x - hw + .012, y - hd + .012, z0 + FOOT), (x + hw - .012, y + hd - .012, z0 + top - RIM), color,
              "plastic")
    m.box((x - hw, y - hd, z0 + top - RIM), (x + hw, y + hd, z0 + top - .008), color, "plastic",
          bevel=m.pick(.006, .003))
    if cover == "open":
        for lo, hi in (((x - hw + .003, y - hd + .003), (x + hw - .003, y - hd + .018)),
                       ((x - hw + .003, y + hd - .018), (x + hw - .003, y + hd - .003)),
                       ((x - hw + .003, y - hd + .018), (x - hw + .018, y + hd - .018)),
                       ((x + hw - .018, y - hd + .018), (x + hw - .003, y + hd - .018))):
            m.box((lo[0], lo[1], z0 + top - .008), (hi[0], hi[1], z0 + top), shade(color, 1.08), "plastic",
                  bevel=m.pick(.002, 0.))
    else:
        m.box((x - hw + .003, y - hd + .003, z0 + top - .008), (x + hw - .003, y + hd - .003, z0 + top),
              shade(color, 1.08), "plastic", bevel=m.pick(.002, 0.))
    if covered:
        lid(m, x, y, tw, td, z0 + top, color, cover == "flaps")
    sides = box_sides(tw, td, th, z0)
    offset = Vector((x, y, 0.))
    for name in ("front", "back", "left", "right"):
        if name not in exterior:
            continue
        s = shifted(sides[name], offset)
        ribs(m, s, top - RIM, color, dark)
        if name in ("left", "right"):
            handle_hole(m, s, top - RIM, dark)
            if cover == "lid":
                latch(m, s, top + LID, shade(color, .7))
        if name == "front":
            label_holder(m, s, top - RIM, dark, seed)
    if not m.hero or "front" not in exterior:
        return
    s = shifted(sides["front"], offset)
    count = max(2, round(2 * s.half / .075))
    m.cylinder(s.at(-s.half + 2 * s.half * (count - .5) / count, FOOT + .035, .0115), s.n, .012, .001, dark,
               "plastic", 16)
    for k in range(4):
        u = -s.half + .045 + k * .011
        m.plate(s, u, FOOT + .025, u + .006, FOOT + .031, .0105, .012, shade(color, .7), "plastic")


def dolly(m: Model, w: float, d: float) -> float:
    hw, hd = w / 2, d / 2
    top = .135
    m.box((-hw + .03, -hd + .03, .012), (hw - .03, hd - .03, top - .012), "#1e2830", "plastic")
    m.box((-hw + .004, -hd + .004, top - .03), (hw - .004, hd - .004, top), "#27343d", "plastic",
          bevel=m.pick(.006, .003))
    m.box((-hw, -hd, .02), (hw, hd, .085), RUBBER, "rubber", bevel=m.pick(.012, .006))
    if m.hero:
        for sx in (-1, 1):
            for sy in (-1, 1):
                c = Vector((sx * (hw - .11), sy * (hd - .11), .045))
                m.cylinder(c, "X", .04, .03, BLACK, "rubber", 24, bevel=.004)
                m.cylinder(c, "X", .02, .034, ZINC, "metal", 16)
                m.box((c.x - .022, c.y - .03, .085), (c.x + .022, c.y + .03, .1), ZINC, "metal", bevel=.002)
        for k in range(8):
            a = k * math.pi / 4
            m.cylinder((math.cos(a) * .2, math.sin(a) * .2, top), "Z", .012, .002, HOLE, "plastic", 12)
        for sx in (-1, 1):
            m.box((sx * hw - .006 * sx - .004, -.12, .03), (sx * hw - .006 * sx + .004, .12, .075), "#e3b52b", "label")
    return top


def tote_stack(m: Model, w: float, d: float, h: float, cols: int = 2, rows: int = 2, layers: int = 2,
               palette: str = "blue", cover: str = "lid", base: str = "none") -> None:
    colours = PALETTES[palette]
    z = 0.
    if base == "pallet":
        pallet(m, w, d, 0.)
        z = .144
    elif base == "dolly":
        z = dolly(m, w, d)
    tw, td = w / cols, d / rows
    th = (h - z) / layers
    for layer in range(layers):
        top = layer == layers - 1
        for i in range(cols):
            for j in range(rows):
                exterior = set()
                if i == 0:
                    exterior.add("left")
                if i == cols - 1:
                    exterior.add("right")
                if j == 0:
                    exterior.add("front")
                if j == rows - 1:
                    exterior.add("back")
                index = layer * cols * rows + i * rows + j
                color = colours[index % len(colours)]
                tote(m, -w / 2 + (i + .5) * tw, -d / 2 + (j + .5) * td, z + layer * th, tw, td, th, color, exterior,
                     cover if top else "stacked", index + 7)


SIZE = (1.06, 1.06)
SPECS = (
    Spec("tote_stack", "obstacle", "warehouse", (*SIZE, .94), tote_stack, "tote_stack", "tote_stack", "grid_lidded",
         options=(("layers", 2), ("palette", "blue"), ("cover", "lid"))),
    Spec("tote_stack_tall", "obstacle", "warehouse", (*SIZE, 1.46), tote_stack, "tote_stack", "tote_stack",
         "pallet_flaps", options=(("layers", 3), ("palette", "green"), ("cover", "flaps"), ("base", "pallet"))),
    Spec("tote_open", "obstacle", "workshop", (1.25, 1.25, .85), tote_stack, "tote_stack", "tote_stack", "wide_open_parts",
         options=(("layers", 2), ("palette", "grey"), ("cover", "open"))),
    Spec("tote_dolly", "obstacle", "warehouse", (*SIZE, 1.18), tote_stack, "tote_stack", "tote_stack", "dolly_flaps",
         options=(("layers", 3), ("palette", "orange"), ("cover", "flaps"), ("base", "dolly"))),
    Spec("tote_low", "obstacle", "office", (*SIZE, .68), tote_stack, "tote_stack", "tote_stack", "low_wide",
         options=(("cols", 2), ("rows", 1), ("layers", 2), ("palette", "blue"), ("cover", "lid"))),
    Spec("tote_wide", "obstacle", "warehouse", (1.4, 1.4, 1.12), tote_stack, "tote_stack", "tote_stack",
         "wide_pallet_grid", options=(("cols", 3), ("rows", 3), ("layers", 2), ("palette", "blue"), ("cover", "lid"),
                                     ("base", "pallet"))),
)
