from __future__ import annotations

from typing import Callable, Dict, Optional, Sequence, Tuple, Union

from families.chicago import (L_CANOPY, L_DECK, L_EDGE, L_POST, L_STEEL, L_STEEL_DARK, STAIR_HOUSING, STAIR_LAMP,
                              STAIR_LETTER, STAIR_LINES, STAIR_SIGN_FACE, bar, convex)
from minimac_kit import MAX_STRETCH, Model, Spec, shade

Vec = Tuple[float, float, float]
Flat = Tuple[float, float]
Source = Dict[str, Union[str, Tuple[str, ...]]]
Piece = Callable[[Model], None]
Stretch = Tuple[Vec, Vec]

RAIL_PITCH = 2.
RAIL_HALF = RAIL_PITCH / 2
RAIL_TOP = 1.07
RAIL_DEPTH = .07
RAIL_POST = .03
NEWEL = .075
NEWEL_DEPTH = .15
NEWEL_TOP = 1.12
EDGE_WIDTH = .61
EDGE_RAISE = .006
DOME_PITCH = .1
BAY = 5.
BAY_HALF = BAY / 2
CANOPY_POST_V = 1.9
CANOPY_TRACK_EAVE = (.05, 2.65)
CANOPY_RIDGE = 3.2
CANOPY_OUTER_EAVE = (3.7, 2.7)
CANOPY_SKIN = .06
CANOPY_LAMPS_V = (1.0, 2.8)
COVER = .12
LAMP_POLE_V = .3
LAMP_TOP = 4.0
LAMP_HEAD_V = (1.05, 1.55)
LAMP_HEAD_Z = (3.95, 4.07)
BENCH_WOOD = "#6b4a2e"
GLASS = "#a7b8bf"
HEATER = "#ff8a3d"
SIGN_SPAN = 1.5
SIGN_PANEL = (.12, .2)
SIGN_Z = (2.1, 2.65)
SIGN_POST_TOP = SIGN_Z[1] + .1
SIGN_LETTERS = (4, 3, 6)
LETTER_PITCH = .12
CHIP = .26
SHELTER_HALF = 1.3
SHELTER_V = (.1, 1.3)
SHELTER_TOP = 2.3
STAIR_POST_TOP = RAIL_TOP
STAIR_NEWEL_TOP = 1.2
PORTAL_CLEAR = 2.2
PORTAL_POST_Y = PORTAL_CLEAR / 2 + .08
PORTAL_X = (-1.4, 1.6)
PORTAL_POSTS_X = (-1.25, 1.45)
PORTAL_ROOF = 3.2
PORTAL_SIGN_X = (-1.4, -1.2)
PORTAL_SIGN_Z = (3.32, 3.92)
PORTAL_TREAD = .28
PORTAL_LAMP_X = (PORTAL_X[0] + .3, PORTAL_X[1] - .3)
PORTAL_LAMP_LOW = PORTAL_ROOF - .04
SHEET_RISER = .183
CAP_RISER = .178
DECK_PITCH = 4.
DECK_HALF = DECK_PITCH / 2
DECK_WIDTH = 3.6
DECK_BOARD = .07
BOARD_COUNT = 26
BOARD_GAP = .012
BOARD_SHADES = (1., .94, 1.05)
STRINGER_AT = (.45, 1.8, 3.15)
STRINGER_LOW = -.37
BEARER_LOW = -.57
BEARER_SPAN = (.2, 3.4)
BEARER_HALF = .075
STOOL_DROP = 1.24
STOOL_PLATE = .16
COVER_TONE = "#5d625f"
SHRINK = 1 / MAX_STRETCH
POST_SLACK = NEWEL - RAIL_POST
BAR_SLACK = NEWEL
OPENING = .1
RUN_STRETCH: Stretch = ((SHRINK, 1., 1.), (MAX_STRETCH, 1., 1.))
BAY_STRETCH: Stretch = ((SHRINK, SHRINK, 1.), (MAX_STRETCH, MAX_STRETCH, 1.))
PORTAL_STRETCH: Stretch = ((1., SHRINK, 1.), (1., MAX_STRETCH, 1.))


def plate(m: Model, x: Flat, v: Flat, z: Flat, color: str, part: str) -> None:
    m.box((x[0], v[0], z[0]), (x[1], v[1], z[1]), color, part)


def slab(m: Model, corners: Sequence[Vec], lift: float, color: str, part: str) -> None:
    top = [(p[0], p[1], p[2] + lift) for p in corners]
    faces = ((0, 1, 2, 3), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7))
    convex(m, list(corners) + top, faces, color, part)


def pickets(m: Model, x: Flat, v: Flat, z: Flat, skip: Sequence[float]) -> None:
    pitch = .1 if m.hero else .25
    count = max(1, int(round((x[1] - x[0]) / pitch)))
    for k in range(count):
        at = x[0] + (k + .5) * (x[1] - x[0]) / count
        if any(abs(at - s) < RAIL_POST + .02 for s in skip):
            continue
        plate(m, (at - .008, at + .008), v, z, L_POST, "paint")


def rail_post(m: Model, x: float) -> None:
    plate(m, (x - RAIL_POST, x + RAIL_POST), (.005, RAIL_DEPTH - .005), (0., RAIL_TOP), L_POST, "paint")
    if m.hero:
        plate(m, (x - .07, x + .07), (0., .11), (0., .012), L_STEEL_DARK, "paint")


def rail_bars(m: Model, x: Flat) -> None:
    plate(m, x, (0., RAIL_DEPTH), (RAIL_TOP - .06, RAIL_TOP), L_POST, "paint")
    for low, high in ((.53, .56), (.08, .11)):
        plate(m, x, (.01, RAIL_DEPTH - .01), (low, high), L_POST, "paint")


def rail_run(m: Model, half: float) -> None:
    if m.far:
        plate(m, (-half - RAIL_POST, half), (0., RAIL_DEPTH), (0., RAIL_TOP), L_POST, "paint")
        return
    rail_post(m, -half)
    rail_bars(m, (-half, half))
    pickets(m, (-half, half), (.027, .043), (.11, RAIL_TOP - .06), (-half,))


def rail(m: Model) -> None:
    rail_run(m, RAIL_HALF)


def rail_short(m: Model) -> None:
    rail_run(m, RAIL_HALF / 2)


def newel(m: Model, x: float) -> None:
    if m.far:
        plate(m, (x - NEWEL - .01, x + NEWEL + .01), (0., NEWEL_DEPTH + .01), (0., NEWEL_TOP + .03), L_POST, "paint")
        return
    plate(m, (x - NEWEL, x + NEWEL), (0., NEWEL_DEPTH), (0., NEWEL_TOP), L_POST, "paint")
    plate(m, (x - NEWEL - .01, x + NEWEL + .01), (0., NEWEL_DEPTH + .01), (NEWEL_TOP, NEWEL_TOP + .03), L_STEEL_DARK,
          "paint")
    if m.hero:
        plate(m, (x - NEWEL - .02, x + NEWEL + .02), (0., NEWEL_DEPTH + .02), (0., .015), L_STEEL_DARK, "paint")


def rail_end(m: Model) -> None:
    newel(m, 0.)


def rail_gap(m: Model) -> None:
    for x in (-RAIL_HALF, RAIL_HALF):
        newel(m, x)


def edge(m: Model) -> None:
    plate(m, (-RAIL_HALF, RAIL_HALF), (0., EDGE_WIDTH), (0., EDGE_RAISE), L_EDGE, "paint")
    if not m.hero:
        return
    for i in range(int(RAIL_PITCH / DOME_PITCH)):
        for j in range(int(EDGE_WIDTH / DOME_PITCH)):
            x = -RAIL_HALF + (i + .5) * DOME_PITCH
            v = (j + .55) * DOME_PITCH
            m.cylinder((x, v, EDGE_RAISE + .0025), "Z", .014, .005, L_EDGE, "paint", 6)


def roof_z(v: float) -> float:
    (va, za), (vb, zb) = CANOPY_TRACK_EAVE, CANOPY_OUTER_EAVE
    if v <= CANOPY_POST_V:
        return za + (CANOPY_RIDGE - za) * (v - va) / (CANOPY_POST_V - va)
    return CANOPY_RIDGE + (zb - CANOPY_RIDGE) * (v - CANOPY_POST_V) / (vb - CANOPY_POST_V)


def roof_point(x: float, v: float, lift: float = 0.) -> Vec:
    return x, v, roof_z(v) + lift


def roof_spans() -> Tuple[Flat, Flat]:
    return (CANOPY_TRACK_EAVE[0], CANOPY_POST_V), (CANOPY_POST_V, CANOPY_OUTER_EAVE[0])


def roof_slopes(m: Model) -> None:
    for v0, v1 in roof_spans():
        corners = [roof_point(-BAY_HALF, v0), roof_point(BAY_HALF, v0), roof_point(BAY_HALF, v1),
                   roof_point(-BAY_HALF, v1)]
        slab(m, corners, CANOPY_SKIN, L_CANOPY, "metal")


def roof_flashing(m: Model) -> None:
    lift = CANOPY_SKIN + .004
    for v0, v1 in roof_spans():
        corners = [roof_point(BAY_HALF - .02, v0, lift), roof_point(BAY_HALF + COVER, v0, lift),
                   roof_point(BAY_HALF + COVER, v1, lift), roof_point(BAY_HALF - .02, v1, lift)]
        slab(m, corners, .006, shade(L_CANOPY, .8), "metal")


def canopy_frame(m: Model) -> None:
    span = (-BAY_HALF, BAY_HALF)
    ridge = roof_z(CANOPY_POST_V)
    plate(m, span, (CANOPY_POST_V - .08, CANOPY_POST_V + .08), (ridge - .25, ridge), L_POST, "paint")
    for v in (CANOPY_POST_V - 1.2, CANOPY_POST_V + 1.2):
        top = min(roof_z(v - .05), roof_z(v + .05))
        plate(m, span, (v - .05, v + .05), (top - .12, top), L_POST, "paint")
    for v0, v1, z in ((CANOPY_TRACK_EAVE[0], CANOPY_TRACK_EAVE[0] + .04, CANOPY_TRACK_EAVE[1]),
                      (CANOPY_OUTER_EAVE[0] - .04, CANOPY_OUTER_EAVE[0], CANOPY_OUTER_EAVE[1])):
        plate(m, span, (v0, v1), (z - .14, z + CANOPY_SKIN), shade(L_CANOPY, .85), "paint")


def canopy_rafters(m: Model) -> None:
    for k in range(4):
        x = -BAY_HALF + 1.25 * (k + .5)
        for v0, v1 in ((CANOPY_TRACK_EAVE[0] + .04, CANOPY_POST_V - .08),
                       (CANOPY_POST_V + .08, CANOPY_OUTER_EAVE[0] - .04)):
            corners = [roof_point(x - .03, v0, -.1), roof_point(x + .03, v0, -.1), roof_point(x + .03, v1, -.1),
                       roof_point(x - .03, v1, -.1)]
            slab(m, corners, .1, L_POST, "paint")


def canopy_post(m: Model, x: float) -> None:
    top = roof_z(CANOPY_POST_V) - .25
    if m.far:
        plate(m, (x - .1, x + .1), (CANOPY_POST_V - .1, CANOPY_POST_V + .1), (0., top), L_POST, "paint")
        return
    m.cylinder((x, CANOPY_POST_V, top / 2), "Z", .1, top, L_POST, "paint", m.seg(12, 8))
    if m.hero:
        m.cylinder((x, CANOPY_POST_V, .2), "Z", .18, .4, L_POST, "paint", 12)
    for v in (CANOPY_POST_V - 1.2, CANOPY_POST_V + 1.2):
        foot = (x, CANOPY_POST_V, top - .85)
        head = (x, v, min(roof_z(v - .05), roof_z(v + .05)) - .12)
        bar(m, foot, head, (1., 0., 0.), .1, .06, L_POST, "paint")


def canopy_lamp(m: Model, v: float) -> None:
    hang = roof_z(v)
    lens = (-BAY_HALF + .4, BAY_HALF - .4)
    plate(m, lens, (v - .05, v + .05), (hang - .2, hang - .16), STAIR_LAMP, "lamp")
    if m.far:
        return
    plate(m, (lens[0] - .03, lens[1] + .03), (v - .07, v + .07), (hang - .16, hang - .1), STAIR_HOUSING, "paint")
    for x in (lens[0] + .3, lens[1] - .3):
        plate(m, (x - .01, x + .01), (v - .01, v + .01), (hang - .1, hang), L_POST, "paint")


def gable(m: Model, x: float) -> None:
    lo, hi = sorted((x, x + (.04 if x < 0 else -.04)))
    profile = [CANOPY_TRACK_EAVE, (CANOPY_POST_V, CANOPY_RIDGE), CANOPY_OUTER_EAVE]
    points = [(lo, v, z) for v, z in profile] + [(hi, v, z) for v, z in profile]
    faces = ((0, 1, 2), (3, 4, 5), (0, 1, 4, 3), (1, 2, 5, 4), (2, 0, 3, 5))
    convex(m, points, faces, shade(L_CANOPY, .9), "paint")


def canopy_base(m: Model, flash: bool = True) -> None:
    roof_slopes(m)
    canopy_post(m, -BAY_HALF)
    for v in CANOPY_LAMPS_V:
        canopy_lamp(m, v)
    if m.far:
        return
    canopy_frame(m)
    if flash:
        roof_flashing(m)
    if m.hero:
        canopy_rafters(m)


def canopy(m: Model) -> None:
    canopy_base(m)


def canopy_start(m: Model) -> None:
    canopy_base(m)
    gable(m, -BAY_HALF)


def canopy_end(m: Model) -> None:
    canopy_base(m, flash=False)
    canopy_post(m, BAY_HALF)
    gable(m, BAY_HALF)


def lamp(m: Model) -> None:
    plate(m, (-.15, .15), (LAMP_POLE_V - .15, LAMP_POLE_V + .15), (0., .02), L_STEEL_DARK, "paint")
    plate(m, (-.13, .13), LAMP_HEAD_V, LAMP_HEAD_Z, STAIR_HOUSING, "paint")
    lens = (LAMP_HEAD_V[0] + .05, LAMP_HEAD_V[1] - .05)
    plate(m, (-.1, .1), lens, (LAMP_HEAD_Z[0] - .04, LAMP_HEAD_Z[0]), STAIR_LAMP, "lamp")
    if m.far:
        plate(m, (-.06, .06), (LAMP_POLE_V - .06, LAMP_POLE_V + .06), (.02, LAMP_TOP), L_POST, "paint")
        return
    m.cylinder((0., LAMP_POLE_V, LAMP_TOP / 2), "Z", .055, LAMP_TOP, L_POST, "paint", m.seg(12, 8))
    m.cylinder((0., LAMP_POLE_V, .35), "Z", .085, .7, L_POST, "paint", m.seg(12, 8))
    m.rod((0., LAMP_POLE_V, LAMP_TOP - .2), (0., LAMP_HEAD_V[0] + .05, LAMP_HEAD_Z[0] + .05), .03, L_POST, "paint",
          m.seg(8, 6))


def bench_frame(m: Model, x: Flat, v: Flat, seat: Flat, back: Flat) -> None:
    for end in (x[0] + .1, x[1] - .1):
        plate(m, (end - .025, end + .025), (v[0], v[1] - .03), (0., seat[0]), L_STEEL_DARK, "paint")
        plate(m, (end - .025, end + .025), (v[0], v[0] + .06), (seat[0], back[1]), L_STEEL_DARK, "paint")


def bench_at(m: Model, x: Flat, v: Flat) -> None:
    seat, back = (.43, .46), (.52, .86)
    if m.far:
        plate(m, x, v, (0., seat[1]), BENCH_WOOD, "wood")
        plate(m, x, (v[0], v[0] + .1), (seat[1], back[1]), BENCH_WOOD, "wood")
        return
    bench_frame(m, x, v, seat, back)
    slats = 4 if m.hero else 1
    depth = (v[1] - v[0] - .06) / slats
    for k in range(slats):
        lo = v[0] + .06 + k * depth
        plate(m, x, (lo + .005, lo + depth - .005), seat, BENCH_WOOD, "wood")
    rows = 3 if m.hero else 1
    height = (back[1] - back[0]) / rows
    for k in range(rows):
        lo = back[0] + k * height
        plate(m, x, (v[0] + .06, v[0] + .1), (lo + .01, lo + height - .01), BENCH_WOOD, "wood")


def bench(m: Model) -> None:
    bench_at(m, (-.9, .9), (.12, .62))


def windbreak_far(m: Model) -> None:
    plate(m, (-1.23, 1.23), (.09, .14), (0., 2.22), GLASS, "clear")
    for x in ((-1.23, -1.17), (1.17, 1.23)):
        plate(m, x, (.14, 1.03), (0., 2.2), GLASS, "clear")


def windbreak(m: Model) -> None:
    if m.far:
        windbreak_far(m)
        return
    plate(m, (-1.17, 1.17), (.1, .12), (.1, 2.18), GLASS, "clear")
    for x in (-1.2, 1.18):
        plate(m, (x, x + .02), (.15, .97), (.1, 2.18), GLASS, "clear")
    for x in (-1.23, 1.17):
        for v in (.09, .97):
            plate(m, (x, x + .06), (v, v + .06), (0., 2.2), L_POST, "paint")
    plate(m, (-1.2, 1.2), (.09, .14), (2.16, 2.22), L_POST, "paint")
    plate(m, (-1.2, 1.2), (.09, .14), (0., .1), L_STEEL_DARK, "paint")
    plate(m, (-1.1, 1.1), (.14, .21), (.74, .78), BENCH_WOOD, "wood")


def letter_spans(total_from: float) -> list[Flat]:
    spans = []
    at = total_from
    for count in SIGN_LETTERS:
        for _ in range(count):
            spans.append((at + .015, at + LETTER_PITCH - .015))
            at += LETTER_PITCH
        at += LETTER_PITCH
    return spans


def letters_width() -> float:
    return (sum(SIGN_LETTERS) + len(SIGN_LETTERS) - 1) * LETTER_PITCH


def chip_spans() -> list[Tuple[Flat, str]]:
    start = -CHIP * len(STAIR_LINES) / 2
    return [((start + k * CHIP + .02, start + (k + 1) * CHIP - .02), color) for k, color in enumerate(STAIR_LINES)]


def sign_face(m: Model, v: Flat) -> None:
    letters = (SIGN_Z[1] - .3, SIGN_Z[1] - .08)
    chips = (SIGN_Z[0] + .06, SIGN_Z[0] + .16)
    half = letters_width() / 2
    if m.far:
        plate(m, (-half, half), v, letters, STAIR_LETTER, "lamp")
        return
    for span in letter_spans(-half):
        plate(m, span, v, letters, STAIR_LETTER, "lamp")
    for span, color in chip_spans():
        plate(m, span, v, chips, color, "lamp")


def sign(m: Model) -> None:
    plate(m, (-SIGN_SPAN, SIGN_SPAN), SIGN_PANEL, SIGN_Z, STAIR_SIGN_FACE, "paint")
    for face in ((SIGN_PANEL[1], SIGN_PANEL[1] + .012), (SIGN_PANEL[0] - .012, SIGN_PANEL[0])):
        sign_face(m, face)
    for x in (-SIGN_SPAN + .2, SIGN_SPAN - .2):
        plate(m, (x - .04, x + .04), SIGN_PANEL, (0., SIGN_POST_TOP), L_POST, "paint")


def heater_bars(m: Model) -> None:
    for side in (-1., 1.):
        lo, hi = sorted((side * .3, side * .9))
        if not m.far:
            plate(m, (lo, hi), (.6, .8), (SHELTER_TOP - .08, SHELTER_TOP), STAIR_HOUSING, "paint")
        plate(m, (lo + .03, hi - .03), (.63, .77), (SHELTER_TOP - .1, SHELTER_TOP - .08), HEATER, "lamp")


def shelter_walls(m: Model) -> None:
    for x in (-SHELTER_HALF + .03, SHELTER_HALF - .03):
        for v in (SHELTER_V[0] + .03, SHELTER_V[1] - .03):
            plate(m, (x - .03, x + .03), (v - .03, v + .03), (0., SHELTER_TOP), L_POST, "paint")
    back = (SHELTER_V[0] + .025, SHELTER_V[0] + .045)
    plate(m, (-SHELTER_HALF + .06, SHELTER_HALF - .06), back, (.1, SHELTER_TOP - .02), GLASS, "clear")
    for x in (-SHELTER_HALF + .02, SHELTER_HALF - .04):
        plate(m, (x, x + .02), (SHELTER_V[0] + .06, SHELTER_V[1] - .06), (.1, SHELTER_TOP - .02), GLASS, "clear")
    for span in ((-SHELTER_HALF + .06, -.45), (.45, SHELTER_HALF - .06)):
        plate(m, span, (SHELTER_V[1] - .045, SHELTER_V[1] - .025), (.1, SHELTER_TOP - .02), GLASS, "clear")
    plate(m, (-SHELTER_HALF, SHELTER_HALF), (SHELTER_V[0], SHELTER_V[0] + .06), (0., .1), L_STEEL_DARK, "paint")


def heater(m: Model) -> None:
    plate(m, (-SHELTER_HALF - .1, SHELTER_HALF + .1), (SHELTER_V[0] - .05, SHELTER_V[1] + .1),
          (SHELTER_TOP, SHELTER_TOP + .1), shade(L_CANOPY, .9), "paint")
    heater_bars(m)
    if m.far:
        plate(m, (-SHELTER_HALF, SHELTER_HALF), (SHELTER_V[0], SHELTER_V[0] + .06), (0., SHELTER_TOP), GLASS, "clear")
        return
    shelter_walls(m)
    plate(m, (-.15, -.05), (SHELTER_V[1] - .025, SHELTER_V[1] - .005), (1.2, 1.32), L_EDGE, "paint")
    bench_at(m, (-1.1, 1.1), (SHELTER_V[0] + .06, SHELTER_V[0] + .46))


def stair_post(m: Model) -> None:
    if m.far:
        plate(m, (-.06, .06), (0., .1), (0., STAIR_POST_TOP), L_POST, "paint")
        return
    plate(m, (-.025, .025), (0., .05), (0., STAIR_POST_TOP), L_POST, "paint")
    plate(m, (-.06, .06), (0., .1), (0., .012), L_STEEL_DARK, "paint")
    if m.hero:
        plate(m, (-.008, .008), (.05, .11), (.86, .876), L_STEEL_DARK, "paint")


def stair_newel(m: Model) -> None:
    if m.far:
        plate(m, (-.1, .1), (0., .2), (0., STAIR_NEWEL_TOP + .04), L_POST, "paint")
        return
    plate(m, (-.1, .1), (0., .2), (0., .015), L_STEEL_DARK, "paint")
    plate(m, (-.05, .05), (.05, .15), (.015, STAIR_NEWEL_TOP), L_POST, "paint")
    plate(m, (-.07, .07), (.03, .17), (STAIR_NEWEL_TOP, STAIR_NEWEL_TOP + .04), L_STEEL_DARK, "paint")


def portal_frame(m: Model) -> None:
    for x in PORTAL_POSTS_X:
        for y in (-PORTAL_POST_Y, PORTAL_POST_Y):
            plate(m, (x - .07, x + .07), (y - .07, y + .07), (0., PORTAL_ROOF), L_POST, "paint")
    half = PORTAL_POST_Y + .17
    plate(m, PORTAL_X, (-half, half), (PORTAL_ROOF, PORTAL_ROOF + .1), shade(L_CANOPY, .9), "paint")
    plate(m, PORTAL_LAMP_X, (-.2, .2), (PORTAL_LAMP_LOW, PORTAL_ROOF), STAIR_LAMP, "lamp")
    if m.far:
        return
    for y in (-PORTAL_POST_Y, PORTAL_POST_Y):
        plate(m, PORTAL_X, (y - .06, y + .06), (PORTAL_ROOF - .22, PORTAL_ROOF), L_POST, "paint")


def portal_sign(m: Model) -> None:
    half = PORTAL_POST_Y + .1
    plate(m, PORTAL_SIGN_X, (-half, half), PORTAL_SIGN_Z, STAIR_SIGN_FACE, "paint")
    face = (PORTAL_SIGN_X[0] - .012, PORTAL_SIGN_X[0])
    letters = (PORTAL_SIGN_Z[1] - .3, PORTAL_SIGN_Z[1] - .08)
    chips = (PORTAL_SIGN_Z[0] + .06, PORTAL_SIGN_Z[0] + .16)
    width = letters_width() / 2
    if m.far:
        plate(m, face, (-width, width), letters, STAIR_LETTER, "lamp")
        return
    for span in letter_spans(-width):
        plate(m, face, span, letters, STAIR_LETTER, "lamp")
    for span, color in chip_spans():
        plate(m, face, span, chips, color, "lamp")


def stair_portal(m: Model) -> None:
    portal_frame(m)
    portal_sign(m)


def board_span(k: int) -> Flat:
    step = DECK_PITCH / BOARD_COUNT
    x0 = -DECK_HALF + k * step
    return x0 + BOARD_GAP / 2, x0 + step - BOARD_GAP / 2


def deck_stringer(m: Model, v: float) -> None:
    span = (-DECK_HALF, DECK_HALF)
    if not m.hero:
        plate(m, span, (v - .06, v + .06), (STRINGER_LOW, -DECK_BOARD), L_STEEL, "paint")
        return
    plate(m, span, (v - .075, v + .075), (-DECK_BOARD - .016, -DECK_BOARD), L_STEEL, "paint")
    plate(m, span, (v - .006, v + .006), (STRINGER_LOW + .016, -DECK_BOARD - .016), L_STEEL, "paint")
    plate(m, span, (v - .075, v + .075), (STRINGER_LOW, STRINGER_LOW + .016), L_STEEL, "paint")


def deck_bearer(m: Model) -> None:
    plate(m, (-BEARER_HALF, BEARER_HALF), BEARER_SPAN, (BEARER_LOW, STRINGER_LOW), L_STEEL_DARK, "paint")


def deck(m: Model) -> None:
    deck_bearer(m)
    if m.far:
        plate(m, (-DECK_HALF, DECK_HALF), (0., DECK_WIDTH), (STRINGER_LOW, 0.), L_DECK, "wood")
        return
    for k in range(BOARD_COUNT):
        tone = shade(L_DECK, BOARD_SHADES[k % len(BOARD_SHADES)])
        plate(m, board_span(k), (0., DECK_WIDTH), (-DECK_BOARD, 0.), tone, "wood")
    for v in STRINGER_AT:
        deck_stringer(m, v)
    plate(m, (-DECK_HALF, DECK_HALF), (DECK_WIDTH - .04, DECK_WIDTH), (-.3, -DECK_BOARD), L_STEEL, "paint")
    plate(m, (-DECK_HALF, DECK_HALF), (0., .04), (-.3, -DECK_BOARD), shade(L_DECK, .8), "wood")
    plate(m, (DECK_HALF, DECK_HALF + COVER), (0., DECK_WIDTH), (0., .006), COVER_TONE, "metal")


def stool_leg(m: Model, v: float) -> None:
    low, high = -STOOL_DROP, BEARER_LOW
    plate(m, (-STOOL_PLATE, STOOL_PLATE), (v - STOOL_PLATE, v + STOOL_PLATE), (low, low + .025), L_STEEL_DARK, "paint")
    plate(m, (-.1, .1), (v - .1, v + .1), (high - .02, high), L_STEEL_DARK, "paint")
    if not m.hero:
        plate(m, (-.07, .07), (v - .07, v + .07), (low + .025, high - .02), L_STEEL, "paint")
        return
    for x in ((-.07, -.058), (.058, .07)):
        plate(m, x, (v - .07, v + .07), (low + .025, high - .02), L_STEEL, "paint")
    plate(m, (-.058, .058), (v - .006, v + .006), (low + .025, high - .02), L_STEEL, "paint")


def stool(m: Model) -> None:
    if m.far:
        plate(m, (-STOOL_PLATE, STOOL_PLATE), (STRINGER_AT[0] - STOOL_PLATE, STRINGER_AT[-1] + STOOL_PLATE),
              (-STOOL_DROP, BEARER_LOW), L_STEEL, "paint")
        return
    for v in STRINGER_AT:
        stool_leg(m, v)
    for k, (v0, v1) in enumerate(zip(STRINGER_AT, STRINGER_AT[1:])):
        low, high = -STOOL_DROP + .08, BEARER_LOW - .06
        start, end = (low, high) if k % 2 == 0 else (high, low)
        bar(m, (-.006, v0 + .07, start), (-.006, v1 - .07, end), (1., 0., 0.), .08, .012, L_STEEL_DARK, "paint")


def three(point: Vec) -> str:
    return f"{point[0]:.3f},{point[2]:.3f},{-point[1] + 0.:.3f}"


def rect(a: Vec, b: Vec) -> str:
    return f"{three(a)},{three(b)}"


def lamps(points: Sequence[Vec]) -> Tuple[str, ...]:
    return tuple(three(p) for p in points)


def edge_source(edge_name: str, pitch: Optional[float]) -> Source:
    found: Source = {"origin": f"deck top at the {edge_name}, mid-length of the piece",
                     "axes": "+x along the edge, +y up, +z off the deck across that edge",
                     "edge_plane": "nothing lies at z > 0",
                     "edge": edge_name}
    if pitch is not None:
        found["pitch"] = f"{pitch:.3f}"
    return found


def rail_source(role: str, pitch: float = RAIL_PITCH) -> Source:
    found = edge_source("outer edge", pitch)
    found["role"] = role
    found["top"] = f"{RAIL_TOP:.3f}"
    found["run"] = "between newels (rail_end at run ends and at outline corners sharper than 10 degrees, rail_gap " \
                   "at a stair), lay modules by arc length along the outline: T whole metres as 2 m modules plus " \
                   f"at most one rail_short, all stretched alike by L / T held to {SHRINK:.3f}..{MAX_STRETCH:.2f}; " \
                   "each module's post sits at its -x end"
    found["run_ends"] = f"the first module's post may sit up to {POST_SLACK:.3f} m either side of its newel's " \
                        f"centre and the last module's bars may end up to {BAR_SLACK:.3f} m either side of theirs, " \
                        "both inside the newel's body under its cap"
    found["fill"] = fill_rule()
    return found


def fill_limits(metres: int) -> Flat:
    slack = POST_SLACK + BAR_SLACK
    return metres * SHRINK - slack, metres * MAX_STRETCH + slack


def fill_rule() -> str:
    slack = POST_SLACK + BAR_SLACK
    one, two, third = fill_limits(1), fill_limits(2), fill_limits(3)
    closed = OPENING + 2 * NEWEL
    return f"T metres fill a run of L m between newel centres when {SHRINK:.3f} T - {slack:.2f} <= L <= " \
           f"{MAX_STRETCH:.2f} T + {slack:.2f}; runs of {one[1]:.2f}..{two[0]:.2f} m and " \
           f"{two[1]:.2f}..{third[0]:.2f} m cannot be filled as one run, so they get a rail_end at mid-run; runs " \
           f"under {closed:.2f} m need no module (the newels leave less than {OPENING:.2f} m open); a run that " \
           f"still cannot be filled ({closed:.2f}..{one[0]:.2f} m or {one[1]:.2f}..{2 * one[0]:.2f} m) is " \
           f"merged with its neighbour by leaving out the newel at the gentler of its two corners"


def end_source() -> Source:
    found = edge_source("outer edge", None)
    found["role"] = "newel closing a rail run; encloses the first module's post and the last module's bars"
    found["top"] = f"{NEWEL_TOP + .03:.3f}"
    found["inset"] = f"reaches {NEWEL + .01:.3f} m along x: an end fence stops at the tactile strip, never at the " \
                     f"track edge"
    return found


def gap_source() -> Source:
    found = rail_source("opening where a stair arrives through the outer edge, in place of one rail module")
    clear = RAIL_PITCH - 2 * (NEWEL + .01)
    found["clear_width"] = f"{clear:.3f} between the newel caps ({clear * SHRINK:.2f}..{clear * MAX_STRETCH:.2f} " \
                           "stretched)"
    return found


def edge_strip_source() -> Source:
    found = edge_source("track edge", RAIL_PITCH)
    found["strip_colour"] = L_EDGE
    found["strip_width"] = f"{EDGE_WIDTH:.3f}"
    found["strip_top"] = f"{EDGE_RAISE:.3f}"
    found["strip_roughness"] = "0.60"
    found["domes"] = "28 mm truncated domes on 100 mm centres, hero tier only; lay this module in place of the " \
                     "page's strip, never on top of it"
    return found


def canopy_source(joins: str) -> Source:
    found = edge_source("track edge", BAY)
    found["joins"] = joins
    found["post"] = three((-BAY_HALF, CANOPY_POST_V, 0.))
    found["eave"] = f"{CANOPY_TRACK_EAVE[1]:.3f}"
    found["ridge"] = f"{CANOPY_RIDGE + CANOPY_SKIN:.3f}"
    found["depth"] = f"{CANOPY_OUTER_EAVE[0]:.3f}"
    found["deck_width"] = f"post foot needs 2.10 m from the track edge; scale z (the manifest's d) by " \
                          f"(deck width - 0.05) / " \
                          f"{CANOPY_OUTER_EAVE[0]:.2f} within {SHRINK:.3f}..{MAX_STRETCH:.2f} so the outer eave " \
                          f"stays inside the outer rail; leave the canopy out on decks under " \
                          f"{CANOPY_OUTER_EAVE[0] * SHRINK + .05:.2f} m (0.96 on the fallback deck)"
    found["lamps"] = lamps([(0., v, roof_z(v) - .2) for v in CANOPY_LAMPS_V])
    found["cover"] = f"{BAY_HALF:.3f},{BAY_HALF + COVER:.3f}"
    return found


def furniture_source(extra: Optional[Dict[str, Union[str, Tuple[str, ...]]]] = None) -> Source:
    found = edge_source("outer edge", None)
    found["keep_clear"] = "an accessible route of at least 0.92 m between the piece and the tactile strip or the " \
                          "canopy post line"
    for key, value in (extra or {}).items():
        found[key] = value
    return found


def sign_labels() -> Tuple[str, ...]:
    half = letters_width() / 2 + .1
    return (rect((-half, SIGN_PANEL[1] + .012, SIGN_Z[0] + .03), (half, SIGN_PANEL[1] + .012, SIGN_Z[1] - .03)),
            rect((-half, SIGN_PANEL[0] - .012, SIGN_Z[0] + .03), (half, SIGN_PANEL[0] - .012, SIGN_Z[1] - .03)))


def stair_source(kind: str, top: float) -> Source:
    return {"origin": "foot of the post on the stringer top at the stair's side edge (0.06 m below the nosing line) "
                      "or on a landing",
            "axes": "+x along the flight (either way: posts and newels are symmetric in x), +y up, "
                    "+z off the stair across its side edge",
            "edge_plane": "nothing lies at z > 0",
            "kind": kind,
            "top": f"{top:.3f}",
            "spacing": "posts at most 1.50 m apart along the run; newels at each end of a flight and at each landing",
            "rails_drawn_by_page": f"handrail: tube 0.042 m, top 0.90 m above the nosing line, 0.10 m inboard of "
                                   f"the posts; guard top: 0.06 x 0.04 m at the post top, 1.07 m above the post foot "
                                   f"(1.01 m above the nosing); infill: pickets 0.016 m at 0.10 m or a mesh band; "
                                   f"colour {L_POST}"}


def step_height(x: float, riser: float) -> float:
    return (int(x // PORTAL_TREAD) + 1) * riser


def portal_headroom(riser: float) -> float:
    return min(PORTAL_ROOF - step_height(PORTAL_X[1], riser), PORTAL_LAMP_LOW - step_height(PORTAL_LAMP_X[1], riser))


def portal_source() -> Source:
    clear = PORTAL_CLEAR
    return {"origin": "sidewalk at the stair foot: centre of the first riser's front edge",
            "axes": "+x up the stair, +y up, +z across",
            "clear_width": f"{clear:.3f} ({clear * SHRINK:.2f}..{clear * MAX_STRETCH:.2f} stretched)",
            "headroom": f"{portal_headroom(SHEET_RISER):.3f} over a {SHEET_RISER:.3f} / {PORTAL_TREAD:.3f} stair, "
                        f"{portal_headroom(CAP_RISER):.3f} over {CAP_RISER:.3f} / {PORTAL_TREAD:.3f}",
            "label_sites": (rect((PORTAL_SIGN_X[0] - .012, -1.0, PORTAL_SIGN_Z[0] + .03),
                                 (PORTAL_SIGN_X[0] - .012, 1.0, PORTAL_SIGN_Z[1] - .03)),),
            "lamps": lamps([((PORTAL_LAMP_X[0] + PORTAL_LAMP_X[1]) / 2, 0., PORTAL_LAMP_LOW)])}


def deck_source() -> Source:
    found = edge_source("track edge", DECK_PITCH)
    found["role"] = "fallback deck for a station with no mapped platform"
    found["deck_width"] = f"{DECK_WIDTH:.3f}"
    found["joins"] = "-x,+x"
    found["cover"] = f"{DECK_HALF:.3f},{DECK_HALF + COVER:.3f}"
    found["bearer"] = (three((-BEARER_HALF, BEARER_SPAN[0], BEARER_LOW)),
                       three((BEARER_HALF, BEARER_SPAN[1], STRINGER_LOW)))
    found["support"] = "chicago_l_platform_stool under the bearer, or a bracket that carries the bearer box"
    return found


def stool_source() -> Source:
    found = edge_source("track edge", DECK_PITCH)
    found["role"] = "carries the fallback deck's bearer on the page's beam top"
    found["bears_on"] = f"y {-STOOL_DROP:.3f} from z {-(STRINGER_AT[0] - STOOL_PLATE):.3f} to " \
                        f"{-(STRINGER_AT[-1] + STOOL_PLATE):.3f}"
    found["needs"] = f"beam top {STOOL_DROP:.3f} below the deck; beam half width >= edge offset + " \
                     f"{STRINGER_AT[-1] + STOOL_PLATE:.3f}"
    return found


def piece(name: str, build: Piece, size: Vec, far: int, source: Source, stretch: Optional[Stretch] = None) -> Spec:
    def run(m: Model, w: float, d: float, h: float) -> None:
        build(m)

    return Spec(name, "dressing", "chicago", size, run, family="l_platform", variant=name.replace("chicago_", ""),
                dirt=0., far_budget=far, source=source, stretch=stretch)


def furniture_specs() -> Tuple[Spec, ...]:
    return (
        piece("chicago_l_platform_lamp", lamp, (.3, 1.55, 4.07), 50,
              furniture_source({"lamps": lamps([(0., 1.3, LAMP_HEAD_Z[0] - .04)])})),
        piece("chicago_l_platform_bench", bench, (1.8, .62, .86), 30, furniture_source()),
        piece("chicago_l_platform_windbreak", windbreak, (2.46, 1.03, 2.22), 40, furniture_source()),
        piece("chicago_l_platform_sign", sign, (3., .22, 2.75), 60,
              furniture_source({"faces": ("toward the track", "toward the street"), "label_sites": sign_labels()})),
        piece("chicago_l_platform_heater", heater, (2.8, 1.4, 2.4), 60,
              furniture_source({"lamps": lamps([(s * .6, .7, SHELTER_TOP - .1) for s in (-1., 1.)]),
                                "button": three((-.1, SHELTER_V[1], 1.26))})),
    )


def edge_specs() -> Tuple[Spec, ...]:
    return (
        piece("chicago_l_platform_rail", rail, (2.03, .07, 1.07), 20, rail_source("guard rail module"), RUN_STRETCH),
        piece("chicago_l_platform_rail_short", rail_short, (1.03, .07, 1.07), 20,
              rail_source("short guard rail module", RAIL_HALF), RUN_STRETCH),
        piece("chicago_l_platform_rail_end", rail_end, (.17, .16, 1.15), 20, end_source()),
        piece("chicago_l_platform_rail_gap", rail_gap, (2.17, .16, 1.15), 30, gap_source(), RUN_STRETCH),
        piece("chicago_l_platform_edge", edge, (2., .61, .01), 20, edge_strip_source(), RUN_STRETCH),
        piece("chicago_l_platform_canopy", canopy, (5.2, 3.65, 3.26), 60, canopy_source("-x,+x"), BAY_STRETCH),
        piece("chicago_l_platform_canopy_start", canopy_start, (5.2, 3.65, 3.26), 70, canopy_source("+x"), BAY_STRETCH),
        piece("chicago_l_platform_canopy_end", canopy_end, (5.2, 3.65, 3.26), 80, canopy_source("-x"), BAY_STRETCH),
    )


def stair_specs() -> Tuple[Spec, ...]:
    return (
        piece("chicago_l_stair_post", stair_post, (.12, .11, 1.07), 30, stair_source("post", STAIR_POST_TOP)),
        piece("chicago_l_stair_newel", stair_newel, (.2, .2, 1.24), 40, stair_source("newel", STAIR_NEWEL_TOP + .04)),
        piece("chicago_l_stair_portal", stair_portal, (3., 2.74, 3.92), 100, portal_source(), PORTAL_STRETCH),
    )


def fallback_specs() -> Tuple[Spec, ...]:
    return (
        piece("chicago_l_platform_deck", deck, (4.12, 3.6, .57), 40, deck_source()),
        piece("chicago_l_platform_stool", stool, (.32, 3.02, .67), 20, stool_source()),
    )


SPECS = edge_specs() + furniture_specs() + stair_specs() + fallback_specs()
