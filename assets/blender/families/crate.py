"""Wooden crate family."""
from __future__ import annotations

import math

from mathutils import Matrix, Vector

from minimac_kit import INK, STEEL, WHITE, ZINC, Model, Side, Spec, box_sides, pallet, shade

PALETTES = {
    "natural": ("#b37a42", "#c99459", "#8f5e30", "#2b1f15", "#2a1d12"),
    "orange": ("#df8836", "#ee9a45", "#b9702b", "#2b1f15", "#1d2a33"),
    "slate": ("#5f7f96", "#6d8ca3", "#4c687c", "#1c2731", "#e7eef2"),
    "weathered": ("#8f8370", "#a39784", "#776c5c", "#26211b", "#2a2620"),
}


def frame(side: Side) -> Matrix:
    return Matrix((side.u, side.v, side.n)).transposed().to_4x4()


def crate_body(m: Model, w: float, d: float, z0: float, hb: float, palette: str, code: str, straps: int,
               lid: bool = True, inset: float = 0.) -> None:
    post_c, slat_c, rail_c, core, ink = PALETTES[palette]
    hw, hd = w / 2, d / 2
    sides = box_sides(w, d, hb, z0)
    if lid:
        m.box((-hw + .04, -hd + .04, z0 + .01), (hw - .04, hd - .04, z0 + hb - .045), core, "wood")
    else:
        m.box((-hw + .04, -hd + .04, z0 + .01), (hw - .04, hd - .04, z0 + .06), core, "wood")
        inner = shade(slat_c, .78)
        for lo, hi in (((-hw + .04, -hd + .04), (hw - .04, -hd + .055)), ((-hw + .04, hd - .055), (hw - .04, hd - .04)),
                       ((-hw + .04, -hd + .055), (-hw + .055, hd - .055)), ((hw - .055, -hd + .055), (hw - .04, hd - .055))):
            m.box((lo[0], lo[1], z0 + .06), (hi[0], hi[1], z0 + hb - .02), inner, "wood")
    rail = min(.11, hb * .14)
    rows = max(2, round((hb - 2 * rail) / .2))
    gap = .014
    slat = (hb - 2 * rail - (rows + 1) * gap) / rows
    o = .011 + inset
    for name, s in sides.items():
        if name == "top":
            continue
        half = s.half
        for u0, u1 in ((-half, -half + .095), (half - .095, half)):
            m.side_board(s, u0, 0., u1, hb, o, o + .02, post_c)
        m.side_board(s, -half + .095, 0., half - .095, rail, o, o + .02, rail_c)
        m.side_board(s, -half + .095, hb - rail, half - .095, hb, o, o + .02, rail_c)
        for k in range(rows):
            v0 = rail + gap + k * (slat + gap)
            m.side_board(s, -half + .095, v0, half - .095, v0 + slat, o + .018, o + .036, slat_c)
            for u in (-half + .12, half - .12):
                for dv in (.3, .7):
                    m.nail(s.at(u, v0 + slat * dv, o + .018), s.n)
        for u in (-half + .0475, half - .0475):
            for v in (rail * .3, rail * .7, hb - rail * .7, hb - rail * .3):
                m.nail(s.at(u, v, o), s.n)
            for k in range(rows):
                m.nail(s.at(u, rail + gap + k * (slat + gap) + slat / 2, o), s.n)
        uspan, vspan = 2 * half - .19, hb - 2 * rail
        if name in ("front", "back"):
            tilt = math.atan2(vspan, uspan) * (1 if name == "front" else -1)
            length = math.hypot(uspan, vspan) - .02
            matrix = Matrix.Translation(s.at(0., hb / 2, o + .009)) @ frame(s) @ Matrix.Rotation(tilt, 4, "Z")
            m.block((length, .085, .016), matrix, rail_c, "wood", bevel=m.pick(.004, .003))
            if m.hero:
                for t in (-.44, -.4, .4, .44):
                    p = matrix @ Vector((t * length, 0., .008))
                    for dy in (-.022, .022):
                        m.nail(p + (matrix.to_3x3() @ Vector((0., dy, 0.))), s.n)
        else:
            for v in (hb - rail - .16, rail + .1):
                m.side_board(s, -half + .2, v, half - .2, v + .06, o + .002, o + .018, rail_c, bevel=.006)
                for u in (-half + .23, half - .23, 0.):
                    m.nail(s.at(u, v + .03, o + .002), s.n)
        for u0, u1, sign in ((-half, -half + .125, 1), (half - .125, half, -1)):
            for v0, v1 in ((0., .11), (hb - .11, hb)):
                m.plate(s, u0, v0, u1, v1, o - .003, o, STEEL, "metal", m.pick(.001, 0.))
                cu = u0 + (u1 - u0) * (.32 if sign > 0 else .68)
                cv = v0 + (v1 - v0) * (.68 if v0 > 0 else .32)
                m.bolt(s.at(cu, cv, o - .003), s.n)
                m.bolt(s.at(u0 + (u1 - u0) * (.75 if sign > 0 else .25), cv, o - .003), s.n, size=.8)
                m.bolt(s.at(cu, v0 + (v1 - v0) * (.25 if v0 > 0 else .75), o - .003), s.n, size=.8)
        if name in ("front", "back"):
            v = rail + gap + (rows - 1) * (slat + gap)
            for du in (-.2, .2):
                m.arrow(s, du, v + slat * .12, slat * .76, o + .018, ink)
            m.digits(s, -.07, rail + gap + slat * .2, code, slat * .6, o + .018, ink)
            if rows >= 3:
                v1 = rail + gap + (slat + gap)
                m.digits(s, -.2, v1 + slat * .28, "FACE UP", slat * .44, o + .018, ink)
        if name == "right":
            v = rail + gap
            m.label_plate(s, -.16, v + .01, .16, v + slat - .01, o + .018, WHITE, INK, 4, "staple", len(code))
    if not lid:
        return
    top = z0 + hb
    boards = max(4, round(d / .2))
    pitch = (d - .008) / boards
    for k in range(boards):
        y0 = -hd + .004 + k * pitch
        m.board((-hw + .004 + inset, y0 + .004, top - .042), (hw - .004 - inset, y0 + pitch - .004, top - .022),
                slat_c)
        for x in (-hw + .05, hw - .05):
            for dy in (.3, .7):
                m.nail(Vector((x, y0 + pitch * dy, top - .022)), Vector((0., 0., 1.)))
    for x in (-hw + .15, hw - .15):
        m.board((x - .045, -hd + .03 + inset, top - .022), (x + .045, hd - .03 - inset, top - .002), rail_c)
        for k in range(boards):
            m.nail(Vector((x, -hd + .004 + (k + .5) * pitch, top - .002)), Vector((0., 0., 1.)))
    for sx in (-1, 1):
        for sy in (-1, 1):
            x0, x1 = sorted((sx * (hw - inset), sx * (hw - .11 - inset)))
            y0, y1 = sorted((sy * (hd - inset), sy * (hd - .11 - inset)))
            m.box((x0, y0, top - .025), (x1, y1, top - .022), STEEL, "metal")
            m.bolt(Vector(((x0 + x1) / 2, (y0 + y1) / 2, top - .022)), Vector((0., 0., 1.)))
    for k in range(straps):
        x = (k - (straps - 1) / 2) * .5 if straps > 1 else .12
        for name in ("front", "back"):
            s = sides[name]
            u = x if name == "front" else -x
            m.band(s.at(u, .004, o - .0015), s.at(u, hb - .002, o - .0015), s.n, .019, .0012, ZINC)
        m.band(Vector((x, -hd + o, top - .0014)), Vector((x, hd - o, top - .0014)), Vector((0., 0., 1.)), .019, .0012,
               ZINC)
        if k == 0:
            s = sides["front"]
            m.buckle(s.at(x, hb * .55, o - .0012), s.n, s.v)


def skids(m: Model, w: float, d: float, height: float, palette: str) -> None:
    post_c, slat_c, rail_c, core, _ = PALETTES[palette]
    hw, hd = w / 2, d / 2
    m.box((-hw + .04, -hd + .04, 0.), (hw - .04, hd - .04, height), core, "wood")
    for y0, y1 in ((-hd + .004, -hd + .1), (-.048, .048), (hd - .1, hd - .004)):
        m.board((-hw + .004, y0, 0.), (hw - .004, y1, height), rail_c, inward=Vector((0., 0., 1.)))
        if m.hero:
            for x in (-hw + .05, 0., hw - .05):
                m.nail(Vector((x, y0 if y0 < 0 else y1, height * .5)), Vector((0., -1. if y0 < 0 else 1., 0.)))


def crate(m: Model, w: float, d: float, h: float, palette: str = "natural", base: str = "skids", code: str = "01",
          straps: int = 2, stack: int = 1, top_palette: str = "") -> None:
    z = 0.
    if base == "skids":
        skids(m, w, d, .07, palette)
        z = .07
    elif base == "pallet":
        pallet(m, w, d, 0., .144)
        z = .144
    if stack == 1:
        crate_body(m, w, d, z, h - z, palette, code, straps)
        return
    lower = (h - z) * .54
    crate_body(m, w, d, z, lower, palette, code, straps)
    crate_body(m, w, d, z + lower, h - z - lower, top_palette or palette, f"{int(code) + 1:02d}", max(1, straps - 1))


def crate_open(m: Model, w: float, d: float, h: float, palette: str = "weathered") -> None:
    skids(m, w, d, .07, palette)
    crate_body(m, w, d, .07, h - .07, palette, "04", 0, lid=False)
    hw, hd = w / 2, d / 2
    fill = h - .05
    m.lumpy((-hw + .045, -hd + .045, .1), (hw - .045, hd - .045, fill), "#c9a66b", "fabric", m.seg(14, 4),
            m.pick(.02, .012), 41, top=1.)
    if m.far:
        return
    items = ((-.22, -.18, .3, .26, .18, "#b98f5c", "cardboard"), (.18, .12, .34, .3, .14, "#a57e4f", "cardboard"),
             (.2, -.26, .16, .16, .1, "#3f7f9a", "plastic"))
    for x, y, a, b, t, color, part in items:
        m.box((x - a / 2, y - b / 2, fill - .06), (x + a / 2, y + b / 2, fill - .06 + t * .45), color, part,
              m.pick(.006, .003))
        if m.hero and part == "cardboard":
            m.box((x - a / 2 + .01, y - .02, fill - .06 + t * .45), (x + a / 2 - .01, y + .02, fill - .06 + t * .45 + .001),
                  "#d6c7a1", "label")


def crate_tarp(m: Model, w: float, d: float, h: float, palette: str = "natural", tarp: str = "#2f6b7a") -> None:
    pallet(m, w, d, 0., .144)
    body = h - .144
    crate_body(m, w, d, .144, body, palette, "06", 0, lid=False, inset=.012)
    hw, hd = w / 2, d / 2
    drape = .144 + body * .45
    m.lumpy((-hw + .002, -hd + .002, drape), (hw - .002, hd - .002, h - .004), tarp, "fabric", m.seg(18, 5),
            m.pick(.016, .008), 77, top=.35)
    if m.far:
        return
    for x in (-hw * .55, hw * .55):
        for name, s in box_sides(w, d, h).items():
            if name in ("front", "back"):
                u = x if name == "front" else -x
                m.band(s.at(u, drape - .01, .0075), s.at(u, h - .01, .0075), s.n, .012, .006, "#d8d1bf", "fabric")
        m.band(Vector((x, -hd + .004, h - .007)), Vector((x, hd - .004, h - .007)), Vector((0., 0., 1.)), .012, .006,
               "#d8d1bf", "fabric")
    if m.hero:
        for name, s in box_sides(w, d, h).items():
            if name == "top":
                continue
            for k in range(5):
                u = -s.half + .1 + k * (2 * s.half - .2) / 4
                m.cylinder(s.at(u, drape + .03, .006), s.n, .009, .004, "#c9cfd2", "metal", 12)
                m.cylinder(s.at(u, drape + .03, .0035), s.n, .0055, .0042, shade(tarp, .55), "fabric", 10)


SIZE = (1.06, 1.06)
SPECS = (
    Spec("crate_slatted", "obstacle", "warehouse", (*SIZE, .94), crate, "crate", "wooden_crate", "slatted"),
    Spec("crate_painted", "obstacle", "warehouse", (*SIZE, .94), crate, "crate", "wooden_crate", "painted",
         options=(("palette", "orange"), ("code", "12"))),
    Spec("crate_low", "obstacle", "warehouse", (*SIZE, .68), crate, "crate", "wooden_crate", "low_slate",
         options=(("palette", "slate"), ("code", "03"), ("straps", 1))),
    Spec("crate_pallet", "obstacle", "warehouse", (*SIZE, 1.18), crate, "crate", "wooden_crate", "on_pallet",
         options=(("base", "pallet"), ("code", "21"))),
    Spec("crate_double", "obstacle", "warehouse", (*SIZE, 1.46), crate, "crate", "wooden_crate", "double_stack",
         options=(("stack", 2), ("code", "30"), ("top_palette", "orange"), ("straps", 1))),
    Spec("crate_open", "obstacle", "warehouse", (*SIZE, .94), crate_open, "crate", "wooden_crate", "open_top"),
    Spec("crate_tarp", "obstacle", "yard", (*SIZE, 1.18), crate_tarp, "crate", "wooden_crate", "tarp"),
    Spec("crate_wide", "obstacle", "warehouse", (1.4, 1.4, 1.12), crate, "crate", "wooden_crate", "wide_weathered",
         options=(("palette", "weathered"), ("base", "pallet"), ("code", "44"))),
    Spec("crate_wide_low", "obstacle", "warehouse", (1.25, 1.25, .85), crate, "crate", "wooden_crate", "wide_low",
         options=(("code", "27"), ("straps", 1))),
)
