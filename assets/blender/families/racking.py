"""Selective pallet racking bays with split end frames so bays repeat into runs."""
from __future__ import annotations

import random
from dataclasses import dataclass

from mathutils import Matrix, Vector

from families.pallet_loads import PALLET_H, light_pallet, rack_load, segment_bars, sticker, text_width
from minimac_kit import (BLACK, HAZARD_YELLOW, INK, ORANGE, RUBBER, TEAL, WHITE, ZINC, Model, Side, Spec,
                         basis, box_sides, shade)

PITCH, DEPTH = 2.7, 1.1
UPRIGHT_W, UPRIGHT_D, SHEET = .08, .07, .0025
FACE = .5
GUARD_W, GUARD_D, GUARD_H = .06, .05, .6
BARRIER = .05
BEAM_H, BEAM_D, STEP = .11, .05, .022
SLOT_PITCH, SLOT_H, SLOT_W = .05, .032, .011
BRACE_W, BRACE_H = .04, .032
PALLET_W, LOAD_Y = 1.2, .53
CORE = "#10171d"
GALV = "#a3adb3"
SAFETY = "#c0392b"
SIGN = "#24323d"
STEEL_DARK = "#2b3742"
PALETTES = {"blue": ("#2d5b86", ORANGE), "orange": ("#e08a2e", "#2f4b63")}
X, Y, Z = Vector((1., 0., 0.)), Vector((0., 1., 0.)), Vector((0., 0., 1.))


@dataclass(frozen=True)
class Frame:
    x0: float
    x1: float
    joint: float | None
    aisle: int

    @property
    def center(self) -> float:
        return (self.x0 + self.x1) / 2

    def span(self, width: float) -> tuple[float, float]:
        if self.joint is None:
            return self.center - width, self.center + width
        if abs(self.joint - self.x0) < 1e-9:
            return self.x0, self.x0 + width
        return self.x1 - width, self.x1

    def bay_walls(self) -> list[tuple[float, float]]:
        if self.joint is None:
            return [(self.x0, -1.), (self.x1, 1.)]
        if abs(self.joint - self.x0) < 1e-9:
            return [(self.x1, 1.)]
        return [(self.x0, -1.)]


@dataclass(frozen=True)
class Level:
    top: float
    deck: str
    loads: tuple[tuple[str, float], ...]


LAYOUTS: dict[str, tuple[Level, ...]] = {
    "low": (Level(0., "", (("cartons", .8), ("wrapped", .82))),
            Level(1., "", (("wrapped", 1.9), ("cartons", 1.86)))),
    "full": (Level(0., "", (("cartons", .82), ("wrapped", .84))),
             Level(1.02, "", (("wrapped", 1.9), ("cartons", 1.86))),
             Level(2.04, "wire", (("cartons", 2.92), ("sacks", 2.78)))),
    "full_end": (Level(0., "", (("cartons", .8), ("cartons", .82))),
                 Level(1.02, "", (("sacks", 1.78), ("wrapped", 1.92))),
                 Level(2.04, "wire", (("cartons", 2.88), ("wrapped", 2.94)))),
    "empty": (Level(1.05, "wire", (("", 0.), ("", 0.))),
              Level(2.05, "wire", (("", 0.), ("", 0.))),
              Level(3.05, "wire", (("", 0.), ("", 0.))),
              Level(4.05, "timber", (("", 0.), ("", 0.)))),
    "half": (Level(0., "", (("cartons", .86), ("", 0.))),
             Level(1.05, "wire", (("", 0.), ("wrapped", 1.86))),
             Level(2.05, "wire", (("cartons", 2.86), ("sacks", 2.78))),
             Level(3.05, "wire", (("", 0.), ("", 0.))),
             Level(4.05, "timber", (("cartons", 4.42), ("", 0.)))),
}


def frames_for(piece: str, hw: float) -> list[Frame]:
    half = UPRIGHT_W / 2
    left = Frame(-hw, -hw + half, -hw, 0)
    right = Frame(hw - half, hw, hw, 0)
    if piece == "end":
        return [left, Frame(hw - BARRIER - UPRIGHT_W, hw - BARRIER, None, 1)]
    return [left, right]


def ys(side: int, d0: float, d1: float) -> tuple[float, float]:
    a, b = side * (FACE - d0), side * (FACE - d1)
    return min(a, b), max(a, b)


def face_of(side: int) -> Side:
    if side < 0:
        return Side(Vector((0., -FACE, 0.)), X, Z, -Y, PITCH / 2)
    return Side(Vector((0., FACE, 0.)), -X, Z, Y, PITCH / 2)


def guard_face(side: int) -> Side:
    if side < 0:
        return Side(Vector((0., -FACE - GUARD_D, 0.)), X, Z, -Y, PITCH / 2)
    return Side(Vector((0., FACE + GUARD_D, 0.)), -X, Z, Y, PITCH / 2)


def clip(poly: list[tuple[float, float]], u0: float, u1: float) -> list[tuple[float, float]]:
    for bound, keep in ((u0, 1.), (u1, -1.)):
        out: list[tuple[float, float]] = []
        for i, a in enumerate(poly):
            b = poly[(i + 1) % len(poly)]
            ina, inb = (a[0] - bound) * keep >= 0, (b[0] - bound) * keep >= 0
            if ina:
                out.append(a)
            if ina != inb:
                t = (bound - a[0]) / (b[0] - a[0])
                out.append((bound, a[1] + (b[1] - a[1]) * t))
        poly = out
        if len(poly) < 3:
            return []
    return poly


def stripes(m: Model, s: Side, u0: float, v0: float, u1: float, v1: float, depth: float, pitch: float,
            color: str = BLACK) -> None:
    rise = v1 - v0
    start = u0 - rise - pitch
    while start < u1:
        poly = clip([(start, v0), (start + pitch / 2, v0), (start + pitch / 2 + rise, v1), (start + rise, v1)], u0, u1)
        if poly:
            m.face_prism(s, poly, depth - .0012, depth, color, "hazard")
        start += pitch


def upright(m: Model, frame: Frame, side: int, height: float, color: str) -> None:
    x0, x1 = frame.x0, frame.x1
    px0, px1 = frame.span(.06)
    plate_y = ys(side, -.004, UPRIGHT_D + .045)
    m.box((px0, plate_y[0], 0.), (px1, plate_y[1], .008), GALV, "galvanised", m.pick(.002, 0.))
    if m.hero:
        anchors = [frame.center - .035, frame.center + .035] if frame.joint is None else [(px0 + px1) / 2]
        for bx in anchors:
            m.bolt(Vector((bx, side * (FACE - UPRIGHT_D - .025), .008)), Z, size=1.3)
    if not m.hero:
        m.box((x0, ys(side, 0., UPRIGHT_D)[0], .008), (x1, ys(side, 0., UPRIGHT_D)[1], height), color, "paint", .003)
        return
    top = height - .005
    m.box((x0 + SHEET, ys(side, SHEET, UPRIGHT_D - .008)[0], .008), (x1 - SHEET, ys(side, SHEET, UPRIGHT_D - .008)[1], top),
          CORE, "paint")
    for wx in (x0, x1 - SHEET):
        m.box((wx, ys(side, 0., UPRIGHT_D)[0], .008), (wx + SHEET, ys(side, 0., UPRIGHT_D)[1], top), color, "paint", .0008)
    lips = [(x0 + SHEET, x0 + .016), (x1 - .016, x1 - SHEET)]
    if frame.joint is not None:
        lips = [lip for lip in lips if abs((lip[0] + lip[1]) / 2 - frame.joint) > .02]
    for a, b in lips:
        m.box((a, ys(side, UPRIGHT_D - SHEET, UPRIGHT_D)[0], .008), (b, ys(side, UPRIGHT_D - SHEET, UPRIGHT_D)[1], top),
              color, "paint", .0006)
    columns = [frame.center - .02, frame.center + .02] if frame.joint is None else [frame.center]
    cuts = sorted([(c - SLOT_W / 2, c + SLOT_W / 2) for c in columns])
    edges = [x0] + [v for cut in cuts for v in cut] + [x1]
    fy = ys(side, 0., SHEET)
    for a, b in zip(edges[0::2], edges[1::2]):
        m.box((a, fy[0], .008), (b, fy[1], top), color, "paint", .0006)
    first = .06
    count = int((top - first - .02) / SLOT_PITCH)
    for a, b in cuts:
        m.box((a, fy[0], .008), (b, fy[1], first), color, "paint")
        for k in range(count):
            z = first + k * SLOT_PITCH + SLOT_H
            m.box((a, fy[0], z), (b, fy[1], min(top, z + SLOT_PITCH - SLOT_H)), color, "paint")
        m.box((a, fy[0], first + count * SLOT_PITCH), (b, fy[1], top), color, "paint")
    m.box((x0, ys(side, 0., UPRIGHT_D)[0], top), (x1, ys(side, 0., UPRIGHT_D)[1], height), RUBBER, "plastic", .0015)
    s = face_of(side)
    u = frame.center * (-side)
    if side < 0:
        half = .016 if frame.joint is None else .012
        m.plate(s, u - half, .7, u + half, .76, -.0007, 0., WHITE, "label")
        m.digits(s, u - .008, .715, "7" if frame.joint is None else "4", .028, -.0007, INK)


def brace_member(m: Model, a: Vector, b: Vector, xa: float, xb: float, color: str, web: float) -> None:
    direction = b - a
    length = direction.length
    center = (a + b) / 2
    center.x = (xa + xb) / 2
    width = xb - xa
    frame = Matrix.Translation(center) @ basis(direction, X)
    if not m.hero:
        m.block((length, BRACE_H, width), frame, color, "paint")
        return
    for sign in (-1, 1):
        m.block((length, SHEET * 1.2, width), frame @ Matrix.Translation((0., sign * (BRACE_H - SHEET) / 2, 0.)), color,
                "paint", .0006)
    m.block((length, BRACE_H, SHEET), frame @ Matrix.Translation((0., 0., web * (width - SHEET) / 2)), shade(color, .92),
            "paint", .0006)


def bracing(m: Model, frame: Frame, height: float, color: str) -> None:
    xa, xb = frame.span(BRACE_W / 2)
    web = 1. if frame.joint is not None and abs(frame.joint - frame.x0) < 1e-9 else -1.
    node_y = FACE - UPRIGHT_D / 2
    low, high = .16, height - .12
    count = max(2, round((high - low) / .78))
    zs = [low + (high - low) * k / count for k in range(count + 1)]
    members = [(Vector((0., -node_y, low)), Vector((0., node_y, low))),
               (Vector((0., -node_y, high)), Vector((0., node_y, high)))]
    for k in range(count):
        sign = 1 if k % 2 == 0 else -1
        members.append((Vector((0., -sign * node_y, zs[k] + .03)), Vector((0., sign * node_y, zs[k + 1] - .03))))
    for a, b in members:
        brace_member(m, a, b, xa, xb, color, web)
    if not m.hero:
        return
    nodes = list(dict.fromkeys((round(p.y, 4), round(p.z, 4)) for pair in members for p in pair))
    for wall, out in frame.bay_walls():
        for y, z in nodes:
            m.bolt(Vector((wall, y, z)), Vector((out, 0., 0.)), size=.9)


def connector(m: Model, xa: float, toward: int, side: int, zt: float, color: str) -> None:
    x0, x1 = sorted((xa - toward * .036, xa + toward * .006))
    fy = ys(side, -.004, 0.)
    m.box((x0, fy[0], zt - .25), (x1, fy[1], zt + .004), shade(color, .9), "paint", m.pick(.001, 0.))
    if not m.hero:
        return
    s = face_of(side)
    xc = xa - toward * .02
    u = xc * (-side)
    for k in range(4):
        m.rivet(s.at(u, zt - .03 - k * .05, -.004), s.n, ZINC)
    weld = sorted((xa + toward * .006, xa + toward * .009))
    m.box((weld[0], ys(side, -.002, BEAM_D)[0], zt - BEAM_H), (weld[1], ys(side, -.002, BEAM_D)[1], zt), shade(color, .7),
          "metal")
    pin = s.at(u, zt - .012, -.004)
    m.cylinder(pin + s.n * .006, s.n, .0042, .012, SAFETY, "plastic", 10)
    m.cylinder(pin + s.n * .0125, s.n, .0065, .002, SAFETY, "plastic", 12)
    m.rod(pin + s.n * .009 + Vector((0., 0., -.004)), pin + s.n * .009 + Vector((0., 0., -.03)), .0013, ZINC, "metal", 6)


def beam(m: Model, xa: float, xb: float, side: int, zt: float, color: str, positions: list[float], rng: random.Random,
         sign_text: str) -> None:
    lower = ys(side, 0., BEAM_D)
    lo, hi = (xa, lower[0], zt - BEAM_H), (xb, lower[1], zt - STEP)
    if m.hero:
        m.panel(lo, hi, color, "paint", .003, dents=3, inward=Vector((0., -side, 0.)))
    else:
        m.box(lo, hi, color, "paint", .004)
    upper = ys(side, 0., BEAM_D - .02)
    m.box((xa, upper[0], zt - STEP), (xb, upper[1], zt), color, "paint", .002)
    connector(m, xa, 1, side, zt, color)
    connector(m, xb, -1, side, zt, color)
    if m.far:
        return
    s = face_of(side)
    mid = (xa + xb) / 2
    u = mid * (-side)
    m.plate(s, u - .075, zt - BEAM_H + .018, u + .075, zt - STEP - .008, -.0012, 0., HAZARD_YELLOW, "label",
            m.pick(.0006, 0.))
    if not m.hero:
        return
    size = .032
    width = text_width(sign_text, size)
    for u0, v0, u1, v1 in segment_bars(sign_text, u - width / 2, zt - BEAM_H + .03, size):
        m.plate(s, u0, v0, u1, v1, -.0024, -.0012, BLACK, "label")
    m.plate(s, u - .065, zt - STEP - .022, u + .065, zt - STEP - .016, -.0018, -.0012, BLACK, "label")
    for px in positions:
        pu = px * (-side)
        sticker(m, s, pu - .05, zt - BEAM_H + .02, pu + .05, zt - STEP - .01, rng)


def wire_deck(m: Model, xa: float, xb: float, zt: float) -> None:
    y0, y1 = -(FACE - BEAM_D + .02), FACE - BEAM_D + .02
    mid = (xa + xb) / 2
    for a, b in ((xa + .006, mid - .005), (mid + .005, xb - .006)):
        if m.far:
            m.box((a, y0, zt - .02), (b, y1, zt - .004), GALV, "galvanised")
            continue
        for cx in (a + .05, (a + b) / 2, b - .05):
            m.box((cx - .016, y0, zt - .021), (cx + .016, y1, zt - .018), GALV, "galvanised", m.pick(.0008, 0.))
            if not m.hero:
                continue
            for wx in (cx - .016, cx + .013):
                m.box((wx, y0, zt - .021), (wx + .003, y1, zt - .009), GALV, "galvanised", .0005)
        if m.hero:
            n = int((b - a - .03) / .05)
            for k in range(n + 1):
                x = a + .015 + (b - a - .03) * k / n
                m.rod((x, y0 + .004, zt - .0035), (x, y1 - .004, zt - .0035), .0022, ZINC, "galvanised", 6)
            n = int((y1 - y0 - .02) / .1)
            for k in range(n + 1):
                y = y0 + .01 + (y1 - y0 - .02) * k / n
                m.rod((a + .008, y, zt - .0079), (b - .008, y, zt - .0079), .0022, ZINC, "galvanised", 6)
            continue
        n = int((b - a) / .2)
        for k in range(n + 1):
            x = a + .015 + (b - a - .03) * k / n
            m.box((x - .002, y0 + .004, zt - .0058), (x + .002, y1 - .004, zt - .0012), ZINC, "galvanised")
        for k in range(4):
            y = y0 + .01 + (y1 - y0 - .02) * k / 3
            m.box((a + .008, y - .002, zt - .0098), (b - .008, y + .002, zt - .0058), ZINC, "galvanised")


def timber_deck(m: Model, xa: float, xb: float, zt: float, rng: random.Random) -> None:
    y0, y1 = -(FACE - BEAM_D + .02), FACE - BEAM_D + .02
    if m.far:
        m.box((xa + .006, y0, zt - .02), (xb - .006, y1, zt), "#a5784a", "wood")
        return
    pitch = .112
    count = int((xb - xa - .012) / pitch)
    gap = (xb - xa - .012 - count * .1) / max(1, count - 1)
    for k in range(count):
        x0 = xa + .006 + k * (.1 + gap)
        tone = shade("#a5784a", rng.uniform(.88, 1.08))
        m.box((x0, y0, zt - .02), (x0 + .1, y1, zt), tone, "wood", m.pick(.003, 0.))
        if m.hero:
            for y in (y0 + .012, y1 - .012):
                for dx in (.025, .075):
                    m.screw(Vector((x0 + dx, y, zt)), Z)
            m.box((x0 + .004, y0 - .0006, zt - .017), (x0 + .096, y0, zt - .003), shade(tone, .7), "wood")
            m.box((x0 + .004, y1, zt - .017), (x0 + .096, y1 + .0006, zt - .003), shade(tone, .7), "wood")


def column_guard(m: Model, frame: Frame, side: int, height: float) -> None:
    x0, x1 = frame.span(GUARD_W)
    face_y = ys(side, -GUARD_D + .0015, -GUARD_D + .0075)
    m.box((x0, face_y[0], .012), (x1, face_y[1], height), HAZARD_YELLOW, "hazard", m.pick(.002, 0.))
    ret_y = ys(side, -GUARD_D + .0015, -.004)
    for a, b in ((x0, x0 + .006), (x1 - .006, x1)):
        m.box((a, ret_y[0], .012), (b, ret_y[1], height), HAZARD_YELLOW, "hazard", m.pick(.0015, 0.))
    base = ys(side, -GUARD_D + .0015, -.004)
    m.box((x0, base[0], 0.), (x1, base[1], .012), shade(HAZARD_YELLOW, .62), "hazard", m.pick(.0015, 0.))
    s = guard_face(side)
    ua, ub = sorted((x0 * (-side), x1 * (-side)))
    if not m.hero:
        if not m.far:
            m.plate(s, ua, height - .07, ub, height - .02, .0003, .0015, BLACK, "hazard")
        return
    stripes(m, s, ua, .03, ub, height - .02, .0015, .09)
    for x in ([frame.center] if frame.joint is None else [(x0 + x1) / 2]):
        m.bolt(Vector((x, side * (FACE + GUARD_D * .45), .012)), Z, size=1.1)


def kerb_rail(m: Model, xa: float, xb: float, side: int) -> None:
    leg = ys(side, -GUARD_D + .0015, -GUARD_D + .008)
    m.box((xa, leg[0], 0.), (xb, leg[1], .15), GALV, "galvanised", m.pick(.0015, 0.))
    foot = ys(side, -GUARD_D + .008, -.01)
    m.box((xa, foot[0], 0.), (xb, foot[1], .008), GALV, "galvanised", m.pick(.001, 0.))
    if not m.hero:
        return
    s = guard_face(side)
    ua, ub = sorted((xa * (-side), xb * (-side)))
    m.plate(s, ua, .105, ub, .145, .0012, .0015, HAZARD_YELLOW, "hazard")
    stripes(m, s, ua, .105, ub, .145, .0012, .08)
    count = max(2, int((xb - xa) / .45))
    for k in range(count):
        x = xa + .08 + (xb - xa - .16) * k / (count - 1)
        m.bolt(Vector((x, side * (FACE + .02), .008)), Z)


def infill(m: Model, frame: Frame, height: float, color: str) -> None:
    if frame.joint is None:
        return
    x0, x1 = frame.span(.004)
    y0, y1 = -(FACE - UPRIGHT_D), FACE - UPRIGHT_D
    sheet = shade(color, .82)
    if m.hero:
        m.box((x0, y0, .01), (x1, y1, height), sheet, "paint", .0015)
        inner = x1 if x0 < 0 else x0
        sign = 1. if x0 < 0 else -1.
        for z in (.16, .34, .52):
            a, b = sorted((inner, inner + sign * .006))
            m.box((a, y0 + .03, z - .018), (b, y1 - .03, z + .018), sheet, "paint", .002)
        return
    m.box((x0, y0, .01), (x1, y1, height), sheet, "paint")


def end_barrier(m: Model, s: Side) -> None:
    m.plate(s, -FACE, .02, FACE, .62, .0015, .0095, HAZARD_YELLOW, "hazard", m.pick(.002, 0.))
    for u in (-FACE + .08, FACE - .08):
        m.plate(s, u - .03, 0., u + .03, .66, .0095, .041, HAZARD_YELLOW, "hazard", m.pick(.002, 0.))
        m.plate(s, u - .045, 0., u + .045, .01, .0095, .049, shade(HAZARD_YELLOW, .6), "hazard", m.pick(.0015, 0.))
        if m.hero:
            m.plate(s, u - .031, .66, u + .031, .666, .0094, .042, RUBBER, "plastic", .001)
            for du in (-.034, .034):
                m.bolt(s.at(u + du, .01, .03), Z)
    if not m.hero:
        if not m.far:
            m.plate(s, -FACE, .5, FACE, .58, .0003, .0015, BLACK, "hazard")
        return
    stripes(m, s, -FACE, .04, FACE, .6, .0015, .14)


def plate_sign(m: Model, s: Side, u0: float, v0: float, u1: float, v1: float, depth: float, color: str) -> None:
    m.plate(s, u0, v0, u1, v1, depth, depth + .008, color, "paint", m.pick(.0015, 0.))
    mid = (v0 + v1) / 2
    m.plate(s, -FACE + .03, mid - .025, FACE - .03, mid + .025, depth + .008, BARRIER, STEEL_DARK, "metal",
            m.pick(.001, 0.))
    if not m.hero:
        return
    for u in (u0 + .025, u1 - .025):
        for v in (v0 + .025, v1 - .025):
            m.rivet(s.at(u, v, depth), s.n)
    for u in (-FACE + .05, FACE - .05):
        m.bolt(s.at(u, mid, depth + .008), s.n, size=.8)


def aisle_sign(m: Model, s: Side, height: float, code: str) -> None:
    v0, v1 = height - .52, height - .18
    plate_sign(m, s, -.32, v0, .32, v1, .004, SIGN)
    m.plate(s, -.32, v1 - .06, .32, v1, .0028, .004, TEAL, "label")
    if not m.hero:
        return
    size = .16
    width = text_width(code, size)
    for u0, a, u1, b in segment_bars(code, -width / 2 - .05, v0 + .05, size):
        m.plate(s, u0, a, u1, b, .0028, .004, WHITE, "label")
    m.arrow(s, .24, v0 + .05, .16, .004, WHITE)
    m.plate(s, -.3, v0 + .015, .3, v0 + .025, .0028, .004, shade(TEAL, .8), "label")


def load_notice(m: Model, s: Side, levels: tuple[Level, ...], height: float) -> None:
    v0 = min(1.25, height * .5)
    v1 = v0 + .42
    plate_sign(m, s, -.17, v0, .17, v1, .004, WHITE)
    m.plate(s, -.17, v1 - .07, .17, v1, .0028, .004, HAZARD_YELLOW, "label")
    if not m.hero:
        return
    for u0, a, u1, b in segment_bars("1000", -.12, v1 - .3, .045):
        m.plate(s, u0, a, u1, b, .0028, .004, INK, "label")
    m.plate(s, .045, v0 + .03, .055, v1 - .1, .0028, .004, INK, "label")
    m.plate(s, .14, v0 + .03, .15, v1 - .1, .0028, .004, INK, "label")
    for k, _ in enumerate(levels):
        v = v0 + .04 + k * (v1 - v0 - .16) / max(1, len(levels))
        m.plate(s, .055, v, .14, v + .008, .0028, .004, ORANGE, "label")
    for k in range(4):
        m.plate(s, -.15, v0 + .04 + k * .035, -.15 + .1 + .04 * (k % 2), v0 + .052 + k * .035, .0028, .004, INK, "label")


def loads(m: Model, level: Level, centers: list[float], seed: int, fill: bool) -> None:
    z0 = level.top
    for index, (kind, top) in enumerate(level.loads):
        if not kind:
            continue
        cx = centers[index]
        light_pallet(m, cx, 0., z0)
        region = (cx - PALLET_W / 2 - .01, -LOAD_Y, cx + PALLET_W / 2 + .01, LOAD_Y)
        rack_load(m, kind, region, z0 + PALLET_H, top, seed * 31 + index * 7 + int(z0 * 10))
        if not fill:
            m.solid((region[0], -LOAD_Y, z0), (region[2], LOAD_Y, top))


def rack_bay(m: Model, w: float, d: float, h: float, layout: str = "full", piece: str = "mid", palette: str = "blue",
             fill: bool = False, seed: int = 1, code: str = "A01") -> None:
    hw = w / 2
    rng = random.Random(seed)
    upright_c, beam_c = PALETTES[palette]
    levels = LAYOUTS[layout]
    frames = frames_for(piece, hw)
    xa, xb = frames[0].x1, frames[1].x0
    gap = (xb - xa - 2 * PALLET_W) / 3
    centers = [xa + gap + PALLET_W / 2, xb - gap - PALLET_W / 2]
    for frame in frames:
        for side in (-1, 1):
            upright(m, frame, side, h, upright_c)
            column_guard(m, frame, side, GUARD_H)
        bracing(m, frame, h, upright_c)
        if fill:
            infill(m, frame, .62, upright_c)
        if not fill:
            gx0, gx1 = frame.span(GUARD_W)
            m.solid((min(gx0, frame.x0), -FACE - GUARD_D, 0.), (max(gx1, frame.x1), FACE + GUARD_D, h))
    if fill:
        ga, gb = frames[0].span(GUARD_W)[1], frames[1].span(GUARD_W)[0]
        for side in (-1, 1):
            kerb_rail(m, ga, gb, side)
    for level in levels:
        if level.top > 0:
            for side in (-1, 1):
                beam(m, xa, xb, side, level.top, beam_c, centers, rng, "1000")
                if not fill:
                    lo = ys(side, -.004, BEAM_D)
                    m.solid((xa - .036, lo[0], level.top - .25), (xb + .036, lo[1], level.top + .004))
            if level.deck == "wire":
                wire_deck(m, xa, xb, level.top)
            elif level.deck == "timber":
                timber_deck(m, xa, xb, level.top, rng)
            if level.deck and not fill:
                m.solid((xa, -(FACE - BEAM_D + .02), level.top - .022), (xb, FACE - BEAM_D + .02, level.top))
        loads(m, level, centers, seed, fill)
    sides = box_sides(w, d, h)
    for frame in frames:
        if frame.aisle == 0:
            continue
        s = sides["left" if frame.aisle < 0 else "right"]
        end_barrier(m, s)
        aisle_sign(m, s, h, code)
        load_notice(m, s, levels, h)
        if not fill:
            x0, x1 = sorted((frame.aisle * hw, frame.aisle * (hw - BARRIER)))
            m.solid((x0, -FACE, 0.), (x1, FACE, .67))
            m.solid((x0, -.32, min(1.25, h * .5)), (x1, .32, h - .18))


def bay_spec(name: str, category: str, height: float, layout: str, piece: str, palette: str, fill: bool, seed: int,
             variant: str, rule: dict[str, object] | None, code: str = "A01") -> Spec:
    stretch = ((.87, .95, .9), (1.15, 1.1, 1.1))
    return Spec(name, category, "warehouse", (PITCH, DEPTH, height), rack_bay, "rack", "selective_racking", variant,
                stretch=stretch, repeat=rule,
                options=(("layout", layout), ("piece", piece), ("palette", palette), ("fill", fill), ("seed", seed),
                         ("code", code)),
                far_budget=900)


def run(end: str | None) -> dict[str, object]:
    return {"axis": "w", "pitch": PITCH, "start": None, "end": end}


SPECS = (
    bay_spec("rack_bay_low", "obstacle", 2., "low", "mid", "blue", True, 3, "low_loaded", run(None)),
    bay_spec("rack_bay_full", "obstacle", 3., "full", "mid", "blue", True, 6, "full_three_level", run("rack_bay_full_end")),
    bay_spec("rack_bay_full_end", "obstacle", 3., "full_end", "end", "blue", True, 8, "full_aisle_end", None, "C02"),
    bay_spec("rack_bay_empty", "structure", 4.5, "empty", "mid", "orange", False, 9, "empty_four_level", run(None)),
    bay_spec("rack_bay_half", "structure", 4.5, "half", "mid", "orange", False, 10, "half_loaded", run(None)),
)
