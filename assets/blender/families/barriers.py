"""Safety fencing, yard fences, gates and traffic barriers."""
from __future__ import annotations

import math
from collections.abc import Callable

import bmesh
from mathutils import Matrix, Vector

from minimac_kit import BLACK, BOLT, HAZARD_YELLOW, INK, WHITE, ZINC, Model, Point, Side, Spec, basis, shade, stable

Profile = list[tuple[float, float]]
Paint = Callable[[float, float, float], tuple[str, str] | None]
Paint3 = Callable[[float, float, float], tuple[str, str] | None]
Dent = Callable[[float, float], float]
Template = tuple[Profile, list[int], list[tuple[float, float]]]
Chip = tuple[int, int, float, float, float]
Recess = tuple[float, float, float, float]

UP = Vector((0., 0., 1.))
FRONT = Vector((0., -1., 0.))
BACK = Vector((0., 1., 0.))
POST_YELLOW = HAZARD_YELLOW
MESH_BLACK = "#20272d"
CAP_BLACK = "#161c21"
CLAMP_GREY = "#3b4650"

MESH_PITCH, MESH_DEPTH, MESH_HEIGHT = 2.0, .16, 2.2
POST, PLATE, PLATE_T, CAP = .06, .16, .008, .012
PANEL_LO, PANEL_HI, FRAME, GAP = .1, 2.1, .025, .012
CLAMP_HEIGHTS = (.3, 1.1, 1.9)
FRAME_DOOR, GATE_PITCH = .03, 1.2
CHROME_DULL = "#aab6bd"
CONCRETE, GALV, GALV_DARK, WIRE_GALV = "#9b9a93", "#a4aeb4", "#7f8a91", "#8d989f"
CHAIN_PITCH, CHAIN_DEPTH, CHAIN_HEIGHT = 2.5, .24, 2.4
LINE_R, TERMINAL_R, COLLAR_R = .03, .038, .12
RAIL_R, RAIL_Z, TENSION_Z = .021, 1.85, .08
BARB_Z = (2.02, 2.14, 2.26)


def cut_box(m: Model, lo: Point, hi: Point, color: str, part: str, bevel: float, cut: float) -> None:
    size = Vector([b - a for a, b in zip(lo, hi)])
    piece = bmesh.new()
    bmesh.ops.create_cube(piece, size=1.)
    bmesh.ops.scale(piece, vec=size, verts=list(piece.verts))
    bmesh.ops.translate(piece, vec=Vector([(a + b) / 2 for a, b in zip(lo, hi)]), verts=list(piece.verts))
    faces: list[bmesh.types.BMFace] = []
    if bevel > 0 and not m.far:
        free = [e for e in piece.edges if not all(abs(v.co.x - cut) < 1e-6 for v in e.verts)]
        faces = list(bmesh.ops.bevel(piece, geom=free, offset=min(bevel, .45 * min(size)), offset_type="OFFSET",
                                     segments=m.seg(3, 1), profile=.5, affect="EDGES", clamp_overlap=True)["faces"])
    m.merge(piece, color, part, faces)


def span(a: float, b: float) -> tuple[float, float]:
    return min(a, b), max(a, b)


def wire(m: Model, a: Point, b: Point, radius: float, color: str, part: str = "metal") -> None:
    if m.hero:
        m.rod(a, b, radius, color, part, 6)
        return
    lo = [min(p, q) - radius for p, q in zip(a, b)]
    hi = [max(p, q) + radius for p, q in zip(a, b)]
    m.box((lo[0], lo[1], lo[2]), (hi[0], hi[1], hi[2]), color, part)


def unique(verts: list[bmesh.types.BMVert]) -> list[bmesh.types.BMVert]:
    out: list[bmesh.types.BMVert] = []
    for v in verts:
        if all(v is not seen for seen in out):
            out.append(v)
    return out


def lathe(m: Model, profile: Profile, segments: int, color: str, part: str, centre: tuple[float, float] = (0., 0.),
          start: float = 0., half: bool = False, paint: Paint | None = None, jitter: float = 0.,
          dent: Dent | None = None, matrix: Matrix | None = None, closed: bool = False) -> None:
    piece = bmesh.new()
    count = segments + 1 if half else segments
    sweep = math.pi if half else math.tau
    rows: list[list[bmesh.types.BMVert]] = []
    for r, z in profile:
        if r <= 1e-9:
            rows.append([piece.verts.new((centre[0], centre[1], z))] * count)
            continue
        row = []
        for k in range(count):
            a = start + sweep * k / segments
            fixed = half and k in (0, segments)
            rr = r if fixed or jitter <= 0 else r * (1 + m.rng.uniform(-jitter, jitter))
            if dent is not None and not fixed:
                rr += dent(a, z)
            row.append(piece.verts.new((centre[0] + rr * math.cos(a), centre[1] + rr * math.sin(a), z)))
        rows.append(row)
    alt: dict[bmesh.types.BMFace, tuple[str, str]] = {}
    loop = rows + rows[:1] if closed else rows
    spots = list(profile) + ([profile[0]] if closed else [])
    for low, high, (r0, z0), (r1, z1) in zip(loop, loop[1:], spots, spots[1:]):
        for k in range(segments):
            j = k + 1 if half else (k + 1) % segments
            quad = unique([low[k], low[j], high[j], high[k]])
            if len(quad) < 3:
                continue
            face = piece.faces.new(quad)
            if paint is not None:
                found = paint(start + sweep * (k + .5) / segments, (z0 + z1) / 2, (r0 + r1) / 2)
                if found is not None:
                    alt[face] = found
    for row in (rows[0], rows[-1]) if not closed else ():
        if row[0] is not row[-1] or not half:
            ring = unique(row)
            if len(ring) >= 3:
                piece.faces.new(ring)
    if half:
        outline = unique([row[0] for row in rows] + [row[-1] for row in reversed(rows)])
        if len(outline) >= 3:
            piece.faces.new(outline)
    if matrix is not None:
        bmesh.ops.transform(piece, matrix=matrix, verts=list(piece.verts))
    m.merge(piece, color, part, alt=alt)


def loft(m: Model, stations: list[tuple[float, Profile]], color: str, part: str, paint: Paint3 | None = None,
         edges: tuple[int, ...] = ()) -> None:
    piece = bmesh.new()
    rings = [[piece.verts.new((x, y, z)) for y, z in profile] for x, profile in stations]
    alt: dict[bmesh.types.BMFace, tuple[str, str]] = {}
    worn: list[bmesh.types.BMFace] = []
    for low, high in zip(rings, rings[1:]):
        n = len(low)
        for k in range(n):
            j = (k + 1) % n
            face = piece.faces.new((low[k], low[j], high[j], high[k]))
            if k in edges or j in edges:
                worn.append(face)
            if paint is not None:
                c = sum((v.co for v in face.verts), Vector()) / 4
                found = paint(c.x, c.y, c.z)
                if found is not None:
                    alt[face] = found
    piece.faces.new(rings[0])
    piece.faces.new(rings[-1])
    m.merge(piece, color, part, worn, alt)


def half_lathe(m: Model, plane: float, profile: Profile, segments: int, color: str,
               part: str, jitter: float = 0.) -> None:
    s = -1 if plane > 0 else 1
    lathe(m, profile, max(2, segments // 2), color, part, (plane, 0.), math.pi / 2 if s < 0 else -math.pi / 2, True,
          jitter=jitter)


def frame_of(direction: Vector) -> Matrix:
    helper = BACK if abs(direction.normalized().dot(BACK)) < .9 else UP
    z = direction.cross(helper)
    return basis(direction, z)


def strand(m: Model, a: Point | Vector, b: Point | Vector, radius: float, color: str, part: str = "metal",
           sides: int = 6) -> None:
    start, end = Vector(a), Vector(b)
    if m.hero:
        m.rod(start, end, radius, color, part, sides)
        return
    matrix = Matrix.Translation((start + end) / 2) @ frame_of(end - start)
    m.block(((end - start).length, 2 * radius, 2 * radius), matrix, color, part)


def anchor(m: Model, x: float, y: float, z: float) -> None:
    if not m.hero:
        return
    m.bolt(Vector((x, y, z)), UP, BOLT, 1.5)
    m.cylinder((x, y, z + .016), "Z", .0045, .008, ZINC, "metal", 8)


def gusset(m: Model, x: float, sy: int, z: float) -> None:
    y0, y1 = POST / 2 * sy, (POST / 2 + .042) * sy
    pts = [(y0, z), (y1, z), (y1, z + .006), (y0 + .006 * sy, z + .07), (y0, z + .07)]
    m.prism(pts if sy > 0 else list(reversed(pts)), x - .003, x + .003, POST_YELLOW, "paint", axis="X")


def post_dressing(m: Model, xc: float, s: int) -> None:
    if not m.hero:
        return
    outer = xc + s * POST / 2
    for y in (-.055, .055):
        anchor(m, xc + s * .055, y, PLATE_T)
    for sy in (-1, 1):
        gusset(m, xc + s * .017, sy, PLATE_T)
        x0, x1 = span(xc + s * .001, outer)
        m.prism([(sy * POST / 2, PLATE_T), (sy * (POST / 2 + .004), PLATE_T), (sy * POST / 2, PLATE_T + .004)],
                x0, x1, shade(POST_YELLOW, .82), "paint", axis="X")
        for k in range(36):
            z = .24 + k * .05
            sx = xc + s * .015
            m.box((sx - .004, sy * POST / 2 - .0003 if sy > 0 else -POST / 2 - .0003, z),
                  (sx + .004, sy * POST / 2 + .0003 if sy > 0 else -POST / 2 + .0003, z + .028), "#2a2410", "paint")
    m.prism([(outer, -POST / 2), (outer + s * .004, -POST / 2), (outer + s * .004, POST / 2), (outer, POST / 2)],
            PLATE_T, PLATE_T + .004, shade(POST_YELLOW, .82), "paint")
    label = s > 0
    if label:
        m.box((xc + .004, -POST / 2 - .0006, 1.42), (xc + .026, -POST / 2, 1.5), WHITE, "label")
        m.box((xc + .007, -POST / 2 - .0009, 1.47), (xc + .023, -POST / 2 - .0006, 1.476), INK, "label")
        m.box((xc + .007, -POST / 2 - .0009, 1.455), (xc + .019, -POST / 2 - .0006, 1.46), INK, "label")


def mesh_stub(m: Model, plane: float) -> None:
    s = -1 if plane > 0 else 1
    x0, x1 = span(plane, plane + s * POST / 2)
    cut_box(m, (x0, -POST / 2, PLATE_T), (x1, POST / 2, MESH_HEIGHT - CAP), POST_YELLOW, "paint", .004, plane)
    p0, p1 = span(plane, plane + s * PLATE / 2)
    cut_box(m, (p0, -PLATE / 2, 0.), (p1, PLATE / 2, PLATE_T), POST_YELLOW, "paint", .002, plane)
    c0, c1 = span(plane, plane + s * (POST / 2 + .002))
    cut_box(m, (c0, -POST / 2 - .002, MESH_HEIGHT - CAP), (c1, POST / 2 + .002, MESH_HEIGHT), CAP_BLACK, "plastic",
            .003, plane)
    post_dressing(m, plane, s)
    m.solid((x0, -POST / 2, 0.), (x1, POST / 2, MESH_HEIGHT))
    m.solid((p0, -PLATE / 2, 0.), (p1, PLATE / 2, PLATE_T))


def mesh_post(m: Model, xc: float) -> None:
    m.box((xc - POST / 2, -POST / 2, PLATE_T), (xc + POST / 2, POST / 2, MESH_HEIGHT - CAP), POST_YELLOW, "paint",
          .004)
    m.box((xc - PLATE / 2, -PLATE / 2, 0.), (xc + PLATE / 2, PLATE / 2, PLATE_T), POST_YELLOW, "paint", .002)
    m.box((xc - POST / 2 - .002, -POST / 2 - .002, MESH_HEIGHT - CAP), (xc + POST / 2 + .002, POST / 2 + .002,
                                                                       MESH_HEIGHT), CAP_BLACK, "plastic", .003)
    for s in (-1, 1):
        post_dressing(m, xc, s)
    m.solid((xc - POST / 2, -POST / 2, 0.), (xc + POST / 2, POST / 2, MESH_HEIGHT))
    m.solid((xc - PLATE / 2, -PLATE / 2, 0.), (xc + PLATE / 2, PLATE / 2, PLATE_T))


def clamp(m: Model, face: float, s: int, z: float) -> None:
    x0, x1 = span(face, face + s * (GAP + .014))
    m.box((x0, -.02, z - .03), (x1, .02, z + .03), CLAMP_GREY, "metal", m.pick(.003, .002))
    if not m.hero:
        return
    for dz in (-.016, .016):
        m.bolt(Vector((face + s * (GAP + .007), -.02, z + dz)), FRONT, ZINC, .8)
        m.cylinder((face + s * (GAP + .007), .0205, z + dz), "Y", .005, .002, ZINC, "metal", 6)
    m.box((x0 + .002, -.0215, z - .026), (x1 - .002, -.02, z - .02), shade(CLAMP_GREY, .7), "metal")


def mesh_infill(m: Model, x0: float, x1: float, z0: float, z1: float) -> None:
    pv = .025 if m.hero else (.05 if not m.far else .2)
    ph = .1 if m.hero else (.1 if not m.far else .4)
    r = .002
    cols = max(1, round((x1 - x0) / pv))
    for k in range(1, cols):
        x = x0 + (x1 - x0) * k / cols
        wire(m, (x, -.002, z0), (x, -.002, z1), r, MESH_BLACK)
        if m.hero:
            for z in (z0 + .001, z1 - .001):
                m.sphere((x, -.002, z), .0034, MESH_BLACK, "metal", 6, .8)
    rows = max(1, round((z1 - z0) / ph))
    for k in range(1, rows):
        z = z0 + (z1 - z0) * k / rows
        wire(m, (x0, .002, z), (x1, .002, z), r, MESH_BLACK)
        if m.hero:
            for x in (x0 + .001, x1 - .001):
                m.sphere((x, .002, z), .0034, MESH_BLACK, "metal", 6, .8)


def mesh_panel(m: Model, x0: float, x1: float, sign: bool = False) -> None:
    f = FRAME
    z0, z1 = PANEL_LO, PANEL_HI
    bevel = m.pick(.002, .0015)
    m.box((x0, -f / 2, z0), (x0 + f, f / 2, z1), MESH_BLACK, "paint", bevel)
    m.box((x1 - f, -f / 2, z0), (x1, f / 2, z1), MESH_BLACK, "paint", bevel)
    m.box((x0 + f, -f / 2, z0), (x1 - f, f / 2, z0 + f), MESH_BLACK, "paint", bevel)
    m.box((x0 + f, -f / 2, z1 - f), (x1 - f, f / 2, z1), MESH_BLACK, "paint", bevel)
    mid = (z0 + z1) / 2
    m.box((x0 + f, -.006, mid - .02), (x1 - f, .006, mid + .02), MESH_BLACK, "paint", bevel)
    mesh_infill(m, x0 + f, x1 - f, z0 + f, mid - .02)
    mesh_infill(m, x0 + f, x1 - f, mid + .02, z1 - f)
    for z in CLAMP_HEIGHTS:
        clamp(m, x0 - GAP, 1, z)
        clamp(m, x1 + GAP, -1, z)
    if m.hero:
        for x in (x0 + f / 2, x1 - f / 2):
            m.box((x - .0105, -.0105, z1 - .002), (x + .0105, .0105, z1 + .0005), CAP_BLACK, "plastic")
        m.box((x1 - f - .12, -f / 2 - .0005, z0 + .004), (x1 - f - .03, -f / 2, z0 + .021), WHITE, "label")
        for k in range(3):
            m.box((x1 - f - .115, -f / 2 - .0008, z0 + .007 + k * .0045), (x1 - f - .05 - k * .012, -f / 2 - .0005,
                                                                              z0 + .009 + k * .0045), INK, "label")
    if sign:
        warning_sign(m, (x0 + x1) / 2, 1.5)
    m.solid((x0 - GAP, -f / 2, z0), (x1 + GAP, f / 2, z1))


def warning_sign(m: Model, x: float, z: float, y: float = -FRAME / 2 - .004, back: float = .006) -> None:
    w, h = .3, .2
    m.box((x - w / 2, y - .002, z - h / 2), (x + w / 2, y, z + h / 2), HAZARD_YELLOW, "label", m.pick(.002, 0.))
    if m.far:
        return
    tri = [(x - .07, z - .06), (x + .07, z - .06), (x, z + .065)]
    inner = [(x - .045, z - .045), (x + .045, z - .045), (x, z + .035)]
    for points, color, depth in ((tri, BLACK, .0012), (inner, HAZARD_YELLOW, .0016)):
        m.prism(points, y - .002 - depth, y - .002, color, "label", axis="Y")
    if m.hero:
        m.box((x - .006, y - .0058, z - .015), (x + .006, y - .0036, z + .02), BLACK, "label")
        m.box((x - .006, y - .0058, z - .033), (x + .006, y - .0036, z - .022), BLACK, "label")
        for cx in (x - w / 2 + .02, x + w / 2 - .02):
            for cz in (z - h / 2 + .02, z + h / 2 - .02):
                m.box((cx - .003, y - .0035, cz - .012), (cx + .003, back, cz - .006), BLACK, "plastic")


def fence_mesh(m: Model, w: float, d: float, h: float, ends: str = "", sign: bool = False) -> None:
    half = w / 2
    left = -half + PLATE / 2 if ends == "start" else -half
    right = half - PLATE / 2 if ends == "end" else half
    if ends == "start":
        mesh_post(m, left)
    else:
        mesh_stub(m, -half)
    if ends == "end":
        mesh_post(m, right)
    else:
        mesh_stub(m, half)
    mesh_panel(m, left + POST / 2 + GAP, right - POST / 2 - GAP, sign)


def hinge(m: Model, face: float, x0: float, z: float) -> None:
    barrel = (face + GAP / 2, -.024)
    m.box((face - .022, -POST / 2 - .003, z - .05), (face + GAP / 2, -POST / 2, z + .05), ZINC, "metal",
          m.pick(.001, 0.))
    m.box((face + GAP / 2, -FRAME_DOOR / 2 - .003, z - .05), (x0 + .045, -FRAME_DOOR / 2, z + .05), ZINC, "metal",
          m.pick(.001, 0.))
    if not m.hero:
        m.cylinder((barrel[0], barrel[1], z), "Z", .008, .1, ZINC, "metal", 8)
        return
    for k in range(3):
        m.cylinder((barrel[0], barrel[1], z - .05 + (k + .5) * .1 / 3), "Z", .008, .1 / 3 - .002, ZINC, "metal", 14,
                   bevel=.001)
    for dz in (-.0525, .0525):
        m.cylinder((barrel[0], barrel[1], z + dz), "Z", .0045, .005, shade(ZINC, .7), "metal", 10)
    for dz in (-.03, 0., .03):
        m.screw(Vector((face - .012, -POST / 2 - .003, z + dz)), FRONT)
        m.screw(Vector((x0 + .03, -FRAME_DOOR / 2 - .003, z + dz)), FRONT)


def lock_case(m: Model, x1: float) -> None:
    lo_x = x1 - .078
    m.box((lo_x, -.034, .95), (x1 - .004, .034, 1.2), "#2b3640", "metal", m.pick(.003, .002))
    m.box((x1 + .001, -.02, 1.0), (x1 + GAP, .02, 1.15), ZINC, "metal", m.pick(.001, 0.))
    for sy in (-1, 1):
        y = sy * .034
        m.cylinder((x1 - .04, y + sy * .004, 1.06), "Y", .022, .008, CHROME_DULL, "metal", m.seg(24, 10))
        lever = Matrix.Translation((x1 - .095, y + sy * .022, 1.06))
        m.block((.12, .02, .014), lever, CHROME_DULL, "metal", m.pick(.004, 0.))
        m.cylinder((x1 - .04, y + sy * .014, 1.06), "Y", .009, .02, CHROME_DULL, "metal", m.seg(14, 8))
        if m.hero:
            m.cylinder((x1 - .04, y + sy * .002, 1.135), "Y", .015, .004, CHROME_DULL, "metal", 20)
            m.box((x1 - .043, y + sy * .0045 - .0008, 1.12), (x1 - .037, y + sy * .0045 + .0008, 1.15), BLACK,
                  "metal")
            for z in (.97, 1.18):
                m.screw(Vector((x1 - .04, y, z)), Vector((0., float(sy), 0.)))
    if m.hero:
        m.box((x1 - .004, -.012, 1.02), (x1 + .004, .012, 1.05), ZINC, "metal")
        for z in (1.02, 1.13):
            m.screw(Vector((x1 + GAP, 0., z)), Vector((-1., 0., 0.)))


def drop_bolt(m: Model, x: float) -> None:
    if not m.hero:
        return
    y = -FRAME_DOOR / 2 - .012
    m.cylinder((x, y, .2), "Z", .007, .26, ZINC, "metal", 12, bevel=.001)
    m.cylinder((x, y, .345), "X", .006, .04, ZINC, "metal", 10)
    for z in (.14, .26):
        m.box((x - .016, y - .012, z), (x + .016, -FRAME_DOOR / 2, z + .022), ZINC, "metal", .001)
    m.cylinder((x, y, .0035), "Z", .016, .007, "#4a4e52", "metal", 16, bevel=.001)


def door_leaf(m: Model, x0: float, x1: float) -> None:
    f = FRAME_DOOR
    z0, z1 = PANEL_LO, PANEL_HI
    bevel = m.pick(.0025, .0015)
    m.box((x0, -f / 2, z0), (x0 + f, f / 2, z1), MESH_BLACK, "paint", bevel)
    m.box((x1 - f, -f / 2, z0), (x1, f / 2, z1), MESH_BLACK, "paint", bevel)
    for za, zb in ((z0, z0 + f), (z1 - f, z1), (.42, .45), (1.05, 1.09)):
        m.box((x0 + f, -f / 2, za), (x1 - f, f / 2, zb), MESH_BLACK, "paint", bevel)
    m.panel((x0 + f, -.001, z0 + f), (x1 - f, .001, .42), "#2c353d", "paint", .0005, 3)
    hazard_panel(m, x0 + f + .03, x1 - f - .03, .2, .27, (-.0035, .0035))
    mesh_infill(m, x0 + f, x1 - f, .45, 1.05)
    mesh_infill(m, x0 + f, x1 - f, 1.09, z1 - f)
    for z in (.3, 1.85):
        hinge(m, x0 - GAP, x0, z)
    lock_case(m, x1)
    drop_bolt(m, x1 - .06)
    if m.hero:
        for x in (x0 + f / 2, x1 - f / 2):
            m.box((x - .0125, -.0125, z1 - .002), (x + .0125, .0125, z1 + .0005), CAP_BLACK, "plastic")
        door_sign(m, (x0 + x1) / 2, 1.5)
    m.solid((x0 - GAP, -.034, z0), (x1 + GAP, .034, z1))


def door_sign(m: Model, x: float, z: float) -> None:
    y = -.0035
    m.box((x - .1, y - .002, z - .1), (x + .1, y, z + .1), "#2f8f5a", "label", m.pick(.002, 0.))
    if m.far:
        return
    lift = y - .0026
    for a0, b0, a1, b1 in ((-.07, -.075, -.06, .07), (-.07, .06, .02, .07), (.01, -.075, .02, .07),
                           (-.07, -.075, .02, -.065)):
        m.box((x + a0, lift, z + b0), (x + a1, y - .002, z + b1), WHITE, "label")
    m.cylinder((x - .015, lift, z), "Y", .006, .0012, WHITE, "label", m.seg(14, 8))
    m.box((x + .035, lift, z - .006), (x + .065, y - .002, z + .006), WHITE, "label")
    m.prism([(x + .062, z - .022), (x + .062, z + .022), (x + .088, z)], lift, y - .002, WHITE, "label", axis="Y")


def fence_mesh_gate(m: Model, w: float, d: float, h: float) -> None:
    half = w / 2
    mesh_stub(m, -half)
    mesh_stub(m, half)
    door_leaf(m, -half + POST / 2 + GAP, half - POST / 2 - GAP)


def chain_stub(m: Model, plane: float) -> None:
    seg = m.seg(32, 12)
    half_lathe(m, plane, collar_profile(m), seg, CONCRETE, "concrete", m.pick(.03, 0.))
    half_lathe(m, plane, [(0., .05), (LINE_R, .05), (LINE_R, CHAIN_HEIGHT - .025), (0., CHAIN_HEIGHT - .025)], seg,
               GALV, "galvanised")
    half_lathe(m, plane, cap_profile(m, LINE_R + .004), seg, GALV_DARK, "galvanised")
    s = -1 if plane > 0 else 1
    x0, x1 = span(plane, plane + s * LINE_R)
    c0, c1 = span(plane, plane + s * COLLAR_R)
    m.solid((x0, -LINE_R, 0.), (x1, LINE_R, CHAIN_HEIGHT))
    m.solid((c0, -COLLAR_R * .8, 0.), (c1, COLLAR_R * .8, .05))
    if m.hero:
        for z in BARB_Z:
            clip_x = plane + s * (LINE_R + .002)
            m.box((min(clip_x, clip_x + s * .01), -.006, z - .006), (max(clip_x, clip_x + s * .01), .006, z + .006),
                  GALV_DARK, "galvanised", .001)


def collar_profile(m: Model) -> Profile:
    if not m.hero:
        return [(0., 0.), (COLLAR_R, 0.), (COLLAR_R, .03), (.075, .05), (0., .05)]
    return [(0., 0.), (COLLAR_R, 0.), (COLLAR_R, .024), (COLLAR_R - .005, .03), (.1, .04), (.08, .048), (.06, .05),
            (0., .05)]


def cap_profile(m: Model, r: float) -> Profile:
    base = CHAIN_HEIGHT - .025
    if not m.hero:
        return [(0., base), (r, base), (r, CHAIN_HEIGHT), (0., CHAIN_HEIGHT)]
    dome = [(r * math.cos(a), CHAIN_HEIGHT - .012 + .012 * math.sin(a))
            for a in (math.pi / 2 * k / 6 for k in range(6))]
    return [(0., base), (r - .001, base), (r, base + .002)] + dome + [(0., CHAIN_HEIGHT)]


def terminal_post(m: Model, xc: float, s: int) -> None:
    seg = m.seg(48, 12)
    lathe(m, collar_profile(m), seg, CONCRETE, "concrete", (xc, 0.), jitter=m.pick(.03, 0.))
    lathe(m, [(0., .05), (TERMINAL_R, .05), (TERMINAL_R, CHAIN_HEIGHT - .025), (0., CHAIN_HEIGHT - .025)], seg, GALV,
          "galvanised", (xc, 0.))
    lathe(m, cap_profile(m, TERMINAL_R + .004), seg, GALV_DARK, "galvanised", (xc, 0.))
    m.solid((xc - TERMINAL_R, -TERMINAL_R, 0.), (xc + TERMINAL_R, TERMINAL_R, CHAIN_HEIGHT))
    m.solid((xc - COLLAR_R * .8, -COLLAR_R * .8, 0.), (xc + COLLAR_R * .8, COLLAR_R * .8, .05))
    bar = xc + s * (TERMINAL_R + .014)
    m.box((bar - .0025, -.0095, TENSION_Z), (bar + .0025, .0095, RAIL_Z - .02), GALV_DARK, "galvanised")
    bands = 6
    for k in range(bands):
        z = TENSION_Z + .08 + (RAIL_Z - TENSION_Z - .2) * k / (bands - 1)
        m.cylinder((xc, 0., z), "Z", TERMINAL_R + .003, .02, GALV_DARK, "galvanised", m.seg(32, 10))
        tab0, tab1 = span(xc + s * TERMINAL_R, bar + s * .004)
        m.box((tab0, -.012, z - .01), (tab1, -.006, z + .01), GALV_DARK, "galvanised", m.pick(.001, 0.))
        m.box((tab0, .006, z - .01), (tab1, .012, z + .01), GALV_DARK, "galvanised", m.pick(.001, 0.))
        if m.hero:
            m.bolt(Vector((bar, -.012, z)), FRONT, ZINC, .7)
            m.cylinder((bar, .0135, z), "Y", .004, .003, ZINC, "metal", 6)
    for z in BARB_Z:
        m.box((xc - .006, -TERMINAL_R - .006, z - .006), (xc + .006, -TERMINAL_R + .002, z + .006), GALV_DARK,
              "galvanised", m.pick(.001, 0.))


def brace(m: Model, xa: float, xb: float, z: float) -> None:
    x0, x1 = span(xa, xb)
    strand(m, (x0, 0., z), (x1, 0., z), RAIL_R * .8, GALV, "galvanised", 12)
    lo_x, hi_x = (x0, x1) if xa < xb else (x1, x0)
    strand(m, (hi_x, .02, .12), (lo_x, .02, z - .05), .005, GALV_DARK, "galvanised", 8)
    if m.hero:
        mid = Vector(((lo_x + hi_x) / 2, .02, (.12 + z - .05) / 2))
        direction = Vector((lo_x - hi_x, 0., z - .17))
        m.block((.12, .016, .022), Matrix.Translation(mid) @ frame_of(direction), GALV_DARK, "galvanised", .002)
        for t in (-.05, .05):
            m.cylinder(mid + direction.normalized() * t, direction, .009, .016, GALV_DARK, "galvanised", 6)


def chain_infill(m: Model, x0: float, x1: float, z0: float, z1: float) -> None:
    a = .05 if m.hero else (.1 if not m.far else .3)
    step = a * math.sqrt(2)
    height = z1 - z0
    radius = .0017 if m.hero else .0015
    for s in (1, -1):
        first = x0 - height if s > 0 else x0
        last = x1 if s > 0 else x1 + height
        count = int((last - first) / step)
        for k in range(count + 1):
            c = first + (k + .5) * step
            lo, hi = (max(x0 - c, 0.), min(x1 - c, height)) if s > 0 else (max(x0 - c, -height), min(x1 - c, 0.))
            if hi - lo < .01:
                continue
            y = .0015 * s if m.hero else 0.
            strand(m, (c + lo, y, z0 + s * lo), (c + hi, y, z0 + s * hi), radius, WIRE_GALV, "galvanised", 6)


def barbed(m: Model, x0: float, x1: float, z: float) -> None:
    pitch = .1 if m.hero else .25
    count = int((x1 - x0) / pitch)
    if not m.hero:
        wire(m, (x0, 0., z), (x1, 0., z), .0018, WIRE_GALV, "galvanised")
    else:
        steps = max(2, int((x1 - x0) / .02))
        for strand_k in range(2):
            pts = []
            for i in range(steps + 1):
                x = x0 + (x1 - x0) * i / steps
                t = math.tau * (x - x0) / .075 + strand_k * math.pi
                pts.append(Vector((x, .0014 * math.cos(t), z + .0014 * math.sin(t))))
            for a, b in zip(pts, pts[1:]):
                m.rod(a, b, .0012, WIRE_GALV, "galvanised", 5)
    if m.far:
        return
    for k in range(count):
        x = x0 + (k + .5) * (x1 - x0) / count
        for sy, sz in ((1, 1), (1, -1)):
            strand(m, (x - .004, -.011 * sy, z - .011 * sz), (x + .004, .011 * sy, z + .011 * sz), .0011, WIRE_GALV,
                   "galvanised", 5)
        if m.hero:
            m.cylinder((x, 0., z), "X", .0032, .007, WIRE_GALV, "galvanised", 8)


def chain_panel(m: Model, x0: float, x1: float) -> None:
    strand(m, (x0, 0., RAIL_Z), (x1, 0., RAIL_Z), RAIL_R, GALV, "galvanised", m.seg(16, 8))
    if m.hero:
        for x, s in ((x0, 1), (x1, -1)):
            m.cylinder((x + s * .012, 0., RAIL_Z), "X", RAIL_R + .004, .024, GALV_DARK, "galvanised", 16, .001)
            m.bolt(Vector((x + s * .012, -RAIL_R - .004, RAIL_Z)), FRONT, ZINC, .7)
    wire(m, (x0, .0, TENSION_Z), (x1, .0, TENSION_Z), .002, WIRE_GALV, "galvanised")
    chain_infill(m, x0 + .01, x1 - .01, TENSION_Z, RAIL_Z - RAIL_R * .3)
    for z in BARB_Z:
        barbed(m, x0, x1, z)
    if m.hero:
        ties = int((x1 - x0) / .3)
        for k in range(ties):
            x = x0 + (k + .5) * (x1 - x0) / ties
            m.cylinder((x, 0., RAIL_Z), "X", RAIL_R + .0018, .004, WIRE_GALV, "galvanised", 12)
            m.cylinder((x, 0., TENSION_Z), "X", .0042, .005, WIRE_GALV, "galvanised", 8)
        m.box(((x0 + x1) / 2 - .15, -.006, 1.3), ((x0 + x1) / 2 + .15, -.004, 1.5), WHITE, "label", .002)
        m.box(((x0 + x1) / 2 - .13, -.0066, 1.43), ((x0 + x1) / 2 + .13, -.006, 1.48), "#c0392b", "label")
        for k in range(3):
            m.box(((x0 + x1) / 2 - .12, -.0066, 1.33 + k * .028), ((x0 + x1) / 2 + .06 - k * .04, -.006,
                                                                   1.342 + k * .028), INK, "label")
        for cx in ((x0 + x1) / 2 - .13, (x0 + x1) / 2 + .13):
            for cz in (1.32, 1.48):
                m.cylinder((cx, -.0042, cz), "Y", .003, .006, WIRE_GALV, "galvanised", 8)
    m.solid((x0, -.012, .05), (x1, .012, BARB_Z[-1] + .012))


def fence_chain(m: Model, w: float, d: float, h: float, ends: str = "") -> None:
    half = w / 2
    left = -half + COLLAR_R if ends == "start" else -half
    right = half - COLLAR_R if ends == "end" else half
    if ends == "start":
        terminal_post(m, left, 1)
        brace(m, left + TERMINAL_R, half - LINE_R - .001, .95)
    else:
        chain_stub(m, -half)
    if ends == "end":
        terminal_post(m, right, -1)
        brace(m, right - TERMINAL_R, -half + LINE_R + .001, .95)
    else:
        chain_stub(m, half)
    x0 = left + (TERMINAL_R + .02 if ends == "start" else LINE_R + .001)
    x1 = right - (TERMINAL_R + .02 if ends == "end" else LINE_R + .001)
    chain_panel(m, x0, x1)


J_LENGTH, J_DEPTH, J_HEIGHT = 2.0, .61, .81
J_BASE, J_LIP, J_KNEE, J_KNEE_Z, J_TOP = .305, .075, .1255, .33, .08
J_CONCRETE = "#aeaba2"
J_RECESSES = ((-.55, .28, .035, .06), (0., .16, .03, .045), (.55, .28, .035, .06))
J_CHAMFER, J_END = .012, .99


def recess_at(recesses: tuple[Recess, ...], x: float, slack: float = 0.) -> tuple[float, float] | None:
    for c, width, depth, height in recesses:
        if abs(x - c) < width / 2 + slack:
            return depth, height
    return None


def curve(points: Profile, radii: list[float], segments: int, step: float) -> tuple[Profile, list[int]]:
    corners: list[int] = []
    shaped: Profile = [points[0]]
    for i in range(1, len(points) - 1):
        prev, here, nxt = Vector(points[i - 1]), Vector(points[i]), Vector(points[i + 1])
        r = radii[i - 1]
        a = here + (prev - here).normalized() * min(r, (prev - here).length * .45)
        b = here + (nxt - here).normalized() * min(r, (nxt - here).length * .45)
        arc = []
        for k in range(segments + 1):
            t = k / segments
            q = a * (1 - t) ** 2 + here * 2 * t * (1 - t) + b * t * t
            arc.append((q.x, q.y))
        shaped.extend(arc)
    shaped.append(points[-1])
    dense: Profile = [shaped[0]]
    for i, (p0, p1) in enumerate(zip(shaped, shaped[1:])):
        n = 1 if i == 0 else max(1, math.ceil(math.dist(p0, p1) / step))
        for k in range(1, n + 1):
            dense.append((p0[0] + (p1[0] - p0[0]) * k / n, p0[1] + (p1[1] - p0[1]) * k / n))
    for i, (y, z) in enumerate(dense):
        for j in range(1, len(points) - 1):
            if math.dist((y, z), points[j]) < radii[j - 1] * 1.2 + 1e-6:
                corners.append(i)
                break
    return dense, corners


def jersey_template(m: Model) -> Template:
    control = [(-J_BASE, .032), (-J_BASE, J_LIP), (-J_KNEE, J_KNEE_Z), (-J_TOP, J_HEIGHT), (0., J_HEIGHT)]
    radii = [.01, m.pick(.07, .03), m.pick(.026, .015)]
    dense, corners = curve(control, radii, m.seg(4, 1), m.pick(.016, 1.))
    upper = dense[1:-1]
    inward = []
    for i in range(len(upper)):
        prev = dense[i]
        nxt = dense[i + 2]
        ty, tz = nxt[0] - prev[0], nxt[1] - prev[1]
        length = math.hypot(ty, tz) or 1.
        inward.append((tz / length, -ty / length))
    return upper, [c - 1 for c in corners if 0 < c < len(dense) - 1], inward


def jersey_side(m: Model, x: float, probe: float, side: int, template: Template, chips: list[Chip]) -> Profile:
    upper, _, inward = template
    found = recess_at(J_RECESSES, probe)
    if found is not None:
        depth, height = found
        lower = [(-J_BASE + depth, 0.), (-J_BASE + depth, height), (-J_BASE, height)]
    else:
        lower = [(-J_BASE, 0.), (-J_BASE, .03), (-J_BASE, .032)]
    out = list(lower)
    for i, (y, z) in enumerate(upper):
        push = 0.
        if m.hero and 0 < i:
            push = stable(f"{round(x * 1000)}:{side}:{i}") % 1000 / 1000 * .0011
            for s, index, centre, width, depth in chips:
                if s == side and abs(i - index) <= 1 and abs(x - centre) < width:
                    push += depth * (1 - ((x - centre) / width) ** 2) * (1. if i == index else .45)
        ny, nz = inward[i]
        out.append((y + ny * push, min(z + nz * push, J_HEIGHT)))
    return out


def jersey_profile(m: Model, x: float, probe: float, template: Template, chips: list[Chip],
                   inset: float = 0.) -> Profile:
    front = jersey_side(m, x, probe, 0, template, chips)
    back = jersey_side(m, x, probe, 1, template, chips)
    full = front + [(0., J_HEIGHT)] + [(-y, z) for y, z in reversed(back)]
    if inset <= 0:
        return full
    return [(math.copysign(max(abs(y) - inset, 0.), y), min(z, J_HEIGHT - inset)) for y, z in full]


def jersey_paint(m: Model, stains: list[tuple[float, float, float, float, str]]) -> Paint3:
    dark = shade(J_CONCRETE, .42)

    def paint(x: float, y: float, z: float) -> tuple[str, str] | None:
        found = recess_at(J_RECESSES, x, 1e-5)
        if found is not None and 1e-4 < z <= found[1] + 1e-4 and abs(y) < J_BASE - 1e-4:
            return dark, "concrete"
        if not m.hero:
            return None
        for x0, x1, z0, z1, color in stains:
            if x0 <= x <= x1 and z0 <= z <= z1 and abs(y) > .015:
                return color, "concrete"
        return None
    return paint


def jersey_stations(m: Model, template: Template, chips: list[Chip]) -> list[tuple[float, Profile]]:
    end = J_END
    inner = end - J_CHAMFER
    bounds = [c + s * width / 2 for c, width, _, _ in J_RECESSES for s in (-1, 1)]
    count = m.seg(124, 1)
    grid = [-inner + 2 * inner * k / count for k in range(count + 1)]
    grid = [x for x in grid if all(abs(x - b) > .004 for b in bounds)]
    xs = sorted(dict.fromkeys(grid + bounds))
    stations = [(-end, jersey_profile(m, -end, -end, template, chips, J_CHAMFER))]
    for x in xs:
        if any(abs(x - b) < 1e-9 for b in bounds):
            stations.append((x, jersey_profile(m, x, x - 1e-5, template, chips)))
            stations.append((x, jersey_profile(m, x, x + 1e-5, template, chips)))
        else:
            stations.append((x, jersey_profile(m, x, x, template, chips)))
    stations.append((end, jersey_profile(m, end, end, template, chips, J_CHAMFER)))
    return stations


def slope_side(back: bool) -> Side:
    dy, dz = J_KNEE - J_TOP, J_HEIGHT - J_KNEE_Z
    length = math.hypot(dy, dz)
    v = Vector((0., dy / length, dz / length))
    n = Vector((0., -dz / length, dy / length))
    origin = Vector((0., -J_KNEE, J_KNEE_Z))
    if back:
        return Side(Vector((0., J_KNEE, J_KNEE_Z)), Vector((-1., 0., 0.)), Vector((0., -v.y, v.z)),
                    Vector((0., -n.y, n.z)), J_LENGTH / 2)
    return Side(origin, Vector((1., 0., 0.)), v, n, J_LENGTH / 2)


def jersey_dressing(m: Model) -> None:
    face = J_END + .002
    for s in (-1, 1):
        x0, x1 = span(s * (J_END - .003), s * face)
        m.box((x0, -.07, .16), (x1, .07, .62), GALV, "galvanised", m.pick(.0008, 0.))
        if m.hero:
            for y in (-.045, .045):
                for z in (.2, .58):
                    m.bolt(Vector((s * face, y, z)), Vector((float(s), 0., 0.)), BOLT, 1.)
            g0, g1 = span(s * face, s * (face + .0012))
            m.box((g0, -.012, .3), (g1, .012, .48), shade(GALV, .6), "galvanised")
    for x in (-.5, .5):
        m.box((x - .045, -.03, J_HEIGHT - .0004), (x + .045, .03, J_HEIGHT + .0006), shade(J_CONCRETE, .4), "concrete")
        if m.hero:
            m.cylinder((x, 0., J_HEIGHT + .0006), "Z", .016, .0012, ZINC, "metal", 16)
            m.cylinder((x, 0., J_HEIGHT + .0014), "Z", .007, .0016, shade(ZINC, .7), "metal", 12)
    if not m.hero:
        return
    for back in (False, True):
        side = slope_side(back)
        m.digits(side, -.62, .2, "21-08", .05, 0., "#4a4a46")
        for u in (-.8, .55):
            m.plate(side, u, .3, u + .22, .36, -.0016, 0., "#e8c21c", "label")
            for k in range(4):
                m.plate(side, u + .01 + k * .055, .305, u + .035 + k * .055, .355, -.0021, -.0016, "#f2e7a8",
                        "label")


def barrier_jersey(m: Model, w: float, d: float, h: float) -> None:
    template = jersey_template(m)
    chips: list[Chip] = []
    corners = template[1]
    if m.hero and corners:
        for _ in range(14):
            chips.append((m.rng.randrange(2), corners[m.rng.randrange(len(corners))], m.rng.uniform(-.95, .95),
                          m.rng.uniform(.02, .07), m.rng.uniform(.004, .012)))
    stains: list[tuple[float, float, float, float, str]] = []
    if m.hero:
        for _ in range(9):
            x = m.rng.uniform(-.95, .9)
            stains.append((x, x + m.rng.uniform(.015, .05), m.rng.uniform(.2, .5), J_HEIGHT, shade(J_CONCRETE, .84)))
        for x in (-.5, .5):
            stains.append((x - .012, x + .012, .45, J_HEIGHT, "#8f7f68"))
        for _ in range(4):
            x = m.rng.uniform(-.9, .7)
            stains.append((x, x + m.rng.uniform(.12, .3), .1, .22, "#6c6862"))
    stations = jersey_stations(m, template, chips)
    edge_ids = tuple(3 + c for c in corners)
    loft(m, stations, J_CONCRETE, "concrete", jersey_paint(m, stains), edge_ids)
    jersey_dressing(m)
    half = J_END + .002
    for z0, z1, y in ((0., .075, J_BASE), (.075, .16, .27), (.16, .25, .21), (.25, .4, .15), (.4, J_HEIGHT, .11)):
        m.solid((-half, -y, z0), (half, y, z1))


B_R, B_PLATE, B_T = .084, .26, .012
REFLECT = "#dfe6ea"
SCUFF = "#3c3b37"
BARE_STEEL = "#70787d"


def bollard_profile(m: Model, h: float) -> Profile:
    top = h - .055
    bands = ((.78, .84), (.9, .96))
    step = m.pick(.008, 1.)
    marks = [B_T] + [z for band in bands for z in band] + [top]
    profile: Profile = [(0., B_T)]
    for z0, z1 in zip(marks, marks[1:]):
        lift = .0012 if any(abs(z0 - a) < 1e-9 for a, _ in bands) else 0.
        n = max(1, math.ceil((z1 - z0) / step))
        for k in range(n + 1):
            profile.append((B_R + lift, z0 + (z1 - z0) * k / n))
    return profile


def bollard_paint(h: float) -> Paint:
    def paint(a: float, z: float, r: float) -> tuple[str, str] | None:
        if .78 < z < .84 or .9 < z < .96:
            return REFLECT, "label"
        if abs(math.remainder(a - 4.1, math.tau)) < .32 and .3 < z < .62 and (int(z * 90) % 4 != 0):
            return SCUFF, "rubber"
        if abs(math.remainder(a - 1.2, math.tau)) < .12 and .05 < z < .16:
            return BARE_STEEL, "metal"
        if abs(math.remainder(a - 2.6, math.tau)) < .06 and .5 < z < .54:
            return BARE_STEEL, "metal"
        return None
    return paint


def bollard_dent(a: float, z: float) -> float:
    da = math.remainder(a - 4.1, math.tau)
    return -.006 * math.exp(-(da / .3) ** 2 - ((z - .45) / .07) ** 2)


def barrier_bollard(m: Model, w: float, d: float, h: float) -> None:
    m.box((-w / 2, -d / 2, 0.), (w / 2, d / 2, B_T), POST_YELLOW, "paint", m.pick(.003, .002))
    seg = m.seg(128, 32)
    lathe(m, bollard_profile(m, h), seg, POST_YELLOW, "paint", paint=bollard_paint(h) if m.hero else None,
          dent=bollard_dent if m.hero else None)
    top = h - .055
    cap = [(B_R + .002, top), (B_R + .002, top + .012)]
    steps = m.seg(10, 2)
    for k in range(1, steps + 1):
        a = math.pi / 2 * k / steps
        cap.append(((B_R + .002) * math.cos(a), top + .012 + (h - top - .012) * math.sin(a)))
    lathe(m, [(0., top)] + cap[:-1] + [(0., h)], seg, POST_YELLOW, "paint")
    for sx, sy, axis in ((1, 0, "X"), (-1, 0, "X"), (0, 1, "Y"), (0, -1, "Y")):
        r0, r1 = B_R - .002, .118
        pts = [(r0, B_T), (r1, B_T), (r1, B_T + .008), (r0 + .006, B_T + .085), (r0, B_T + .085)]
        if axis == "X":
            pts = [(sx * a, b) for a, b in pts]
            m.prism(pts if sx > 0 else list(reversed(pts)), -.004, .004, POST_YELLOW, "paint", axis="Y")
        else:
            pts = [(sy * a, b) for a, b in pts]
            m.prism(pts if sy > 0 else list(reversed(pts)), -.004, .004, POST_YELLOW, "paint", axis="X")
    if m.hero:
        for k in range(72):
            a = math.tau * k / 72
            m.sphere((math.cos(a) * (B_R + .0015), math.sin(a) * (B_R + .0015), B_T + .002), .0042,
                     shade(POST_YELLOW, .85), "paint", 8, .7)
        for k in range(64):
            a = math.tau * k / 64
            m.sphere((math.cos(a) * (B_R + .002), math.sin(a) * (B_R + .002), top), .0026, shade(POST_YELLOW, .85),
                     "paint", 6, .7)
    for sx in (-1, 1):
        for sy in (-1, 1):
            x, y = sx * (w / 2 - .03), sy * (d / 2 - .03)
            if m.hero:
                m.bolt(Vector((x, y, B_T)), UP, BOLT, 1.7)
                m.cylinder((x, y, B_T + .018), "Z", .0052, .01, ZINC, "metal", 10)
            else:
                m.cylinder((x, y, B_T + .004), "Z", .012, .008, BOLT, "metal", 6)
    m.solid((-w / 2, -d / 2, 0.), (w / 2, d / 2, B_T))
    m.solid((-B_R * .9, -B_R * .9, 0.), (B_R * .9, B_R * .9, h))
    m.solid((-.118, -.004, B_T), (.118, .004, B_T + .085))
    m.solid((-.004, -.118, B_T), (.004, .118, B_T + .085))


CONE_ORANGE = "#ee6a1f"
CONE_BASE = "#1e2326"
C_BASE_T, C_R0, C_R1, C_TOP = .035, .135, .03, .74


def cone_radius(z: float) -> float:
    return C_R0 + (C_R1 - C_R0) * (z - .06) / (C_TOP - .06)


def cone_profile(m: Model) -> Profile:
    step = m.pick(.0065, 1.)
    bands = ((.33, .43), (.47, .62))
    marks = [.06] + [z for band in bands for z in band] + [C_TOP - .01]
    profile: Profile = [(0., C_BASE_T), (.165, C_BASE_T), (.16, C_BASE_T + .008), (.148, .045)]
    for z0, z1 in zip(marks, marks[1:]):
        lift = .001 if any(abs(z0 - a) < 1e-9 for a, _ in bands) else 0.
        n = max(1, math.ceil((z1 - z0) / step))
        for k in range(n + 1):
            z = z0 + (z1 - z0) * k / n
            profile.append((cone_radius(z) + lift, z))
    profile += [(C_R1 - .002, C_TOP), (C_R1 - .006, .75), (.022, .75), (.02, .72), (0., .715)]
    return profile


def cone_paint(a: float, z: float, r: float) -> tuple[str, str] | None:
    if .33 < z < .43 or .47 < z < .62:
        return REFLECT, "label"
    if r < .0225:
        return "#2a1a10", "plastic"
    if abs(math.remainder(a - .7, math.tau)) < .25 and .1 < z < .26 and int(z * 120) % 3 == 0:
        return "#7a4a2a", "plastic"
    return None


def rounded_square(half: float, radius: float, segments: int) -> Profile:
    pts: Profile = []
    for cx, cy, a0 in ((half - radius, half - radius, 0.), (-half + radius, half - radius, math.pi / 2),
                       (-half + radius, -half + radius, math.pi), (half - radius, -half + radius, 1.5 * math.pi)):
        for k in range(segments + 1):
            a = a0 + math.pi / 2 * k / segments
            pts.append((cx + radius * math.cos(a), cy + radius * math.sin(a)))
    return pts


def barrier_cone(m: Model, w: float, d: float, h: float) -> None:
    half = w / 2
    m.prism(rounded_square(half, .04, m.seg(12, 2)), 0., C_BASE_T, CONE_BASE, "rubber", bevel=m.pick(.006, .003))
    lathe(m, cone_profile(m), m.seg(144, 32), CONE_ORANGE, "plastic", paint=cone_paint)
    lathe(m, [(.163, C_BASE_T), (.175, C_BASE_T), (.175, C_BASE_T + .004), (.168, C_BASE_T + .007),
              (.163, C_BASE_T + .007)], m.seg(144, 32), shade(CONE_BASE, 1.2), "rubber", closed=True)
    if m.hero:
        for sx in (-1, 1):
            for sy in (-1, 1):
                m.cylinder((sx * (half - .035), sy * (half - .035), C_BASE_T + .0005), "Z", .014, .002,
                           shade(CONE_BASE, .6), "rubber", 20)
        top = Side(Vector((0., 0., C_BASE_T)), Vector((1., 0., 0.)), Vector((0., 1., 0.)), UP, half)
        m.digits(top, -.03, -half + .012, "750", .022, 0., "#3a454c")
        for k in range(4):
            a = math.pi / 2 * k + math.pi / 4
            m.sphere((math.cos(a) * .147, math.sin(a) * .147, .05), .008, shade(CONE_ORANGE, .9), "plastic", 10, .8)
    m.solid((-half, -half, 0.), (half, half, C_BASE_T))
    for z0, z1, r in ((C_BASE_T, .26, .12), (.26, .5, .09), (.5, h, .05)):
        m.solid((-r, -r, z0), (r, r, z1))


PED_RAIL_R, PED_POST, PED_X = .021, .05, .92
PED_RAILS = (.55, .93)


def stripe_paint(pitch: float) -> Paint:
    def paint(a: float, z: float, r: float) -> tuple[str, str] | None:
        if (z / pitch + a / math.tau) % 1. < .5:
            return BLACK, "hazard"
        return None
    return paint


def striped_rail(m: Model, x0: float, x1: float, z: float) -> None:
    length = x1 - x0
    step = m.pick(.01, .03)
    n = max(1, math.ceil(length / step))
    profile: Profile = [(0., 0.)] + [(PED_RAIL_R, length * k / n) for k in range(n + 1)] + [(0., length)]
    matrix = Matrix.Translation((x0, 0., z)) @ Matrix.Rotation(math.pi / 2, 4, "Y")
    lathe(m, profile, m.seg(48, 10), HAZARD_YELLOW, "hazard", paint=stripe_paint(.16), matrix=matrix)


def ped_upright(m: Model, x: float, d: float, h: float) -> None:
    p = PED_POST / 2
    m.box((x - p, -p, .025), (x + p, p, h - .02), POST_YELLOW, "paint", m.pick(.004, .002))
    m.box((x - p - .002, -p - .002, h - .02), (x + p + .002, p + .002, h), CAP_BLACK, "plastic", m.pick(.004, .002))
    m.box((x - .035, -d / 2 + .01, .01), (x + .035, d / 2 - .01, .025), POST_YELLOW, "paint", m.pick(.003, .002))
    for sy in (-1, 1):
        y0, y1 = span(sy * (d / 2 - .07), sy * d / 2)
        m.box((x - .035, y0, 0.), (x + .035, y1, .01), BLACK, "rubber", m.pick(.002, 0.))
        if m.hero:
            for k in range(6):
                yy = y0 + .006 + k * .0105
                m.box((x - .03, yy, 0.), (x + .03, yy + .004, .0015), shade(BLACK, 1.6), "rubber")
            pts = [(sy * p, .025), (sy * .14, .025), (sy * .14, .031), (sy * (p + .004), .16), (sy * p, .16)]
            m.prism(pts if sy > 0 else list(reversed(pts)), x - .003, x + .003, POST_YELLOW, "paint", axis="X")
            m.bolt(Vector((x, sy * (d / 2 - .04), .025)), UP, BOLT, 1.)
    if m.hero:
        for z in (.75, .82):
            m.box((x - p + .006, -p - .0008, z), (x + p - .006, -p, z + .05), REFLECT, "label")
        m.box((x - p + .004, p, .3), (x + p - .004, p + .0006, .36), WHITE, "label")
        for k in range(3):
            m.box((x - p + .008, p + .0006, .31 + k * .016), (x + p - .02 + k * .004, p + .0009, .318 + k * .016),
                  INK, "label")
    m.solid((x - .035, -d / 2, 0.), (x + .035, d / 2, .025))
    m.solid((x - p, -p, 0.), (x + p, p, h))


def coupler(m: Model, x: float, s: int, z: float) -> None:
    p = PED_POST / 2
    root = x + s * p
    if s > 0:
        pts = [(root, 0., z), (root + .03, 0., z), (root + .045, 0., z + .015), (root + .045, 0., z + .05)]
        m.tube([Vector(q) for q in pts], .007, ZINC, "metal", m.seg(12, 6))
    else:
        m.box((root - .05, -.012, z - .01), (root, .012, z + .03), ZINC, "metal", m.pick(.002, 0.))
        if m.hero:
            m.cylinder((root - .035, 0., z + .01), "Z", .009, .041, "#1c2328", "metal", 14)


def clip_x(points: Profile, lo: float, hi: float) -> Profile:
    out = points
    for limit, keep in ((lo, 1.), (hi, -1.)):
        result: Profile = []
        for a, b in zip(out, out[1:] + out[:1]):
            inside_a = (a[0] - limit) * keep >= 0
            inside_b = (b[0] - limit) * keep >= 0
            if inside_a:
                result.append(a)
            if inside_a != inside_b:
                t = (limit - a[0]) / (b[0] - a[0])
                result.append((limit, a[1] + (b[1] - a[1]) * t))
        out = result
        if not out:
            return out
    return out


def hazard_panel(m: Model, x0: float, x1: float, z0: float, z1: float, plate: tuple[float, float], margin: float = 0.,
                 lift: float = .0012) -> None:
    m.box((x0, plate[0], z0), (x1, plate[1], z1), HAZARD_YELLOW, "hazard", m.pick(.002, 0.))
    if m.far:
        return
    lo, hi = z0 + margin, z1 - margin
    rise = hi - lo
    pitch = .07
    for y0, y1 in ((plate[0] - lift, plate[0]), (plate[1], plate[1] + lift)):
        for k in range(int((x1 - x0 + rise) / pitch) + 2):
            u = x0 - rise + k * pitch
            pts = [(u, lo), (u + pitch / 2, lo), (u + pitch / 2 + rise, hi), (u + rise, hi)]
            clipped = clip_x(pts, x0 + margin, x1 - margin)
            if len(clipped) >= 3:
                m.prism(clipped, y0, y1, BLACK, "hazard", axis="Y")


def barrier_pedestrian(m: Model, w: float, d: float, h: float) -> None:
    x = PED_X
    for s in (-1, 1):
        ped_upright(m, s * x, d, h)
    inner = x - PED_POST / 2
    for z in PED_RAILS:
        striped_rail(m, -inner, inner, z)
        m.solid((-inner, -PED_RAIL_R, z - PED_RAIL_R), (inner, PED_RAIL_R, z + PED_RAIL_R))
        if m.hero:
            for s in (-1, 1):
                for k in range(20):
                    a = math.tau * k / 20
                    m.sphere((s * (inner - .002), math.cos(a) * (PED_RAIL_R + .001), z + math.sin(a) * (PED_RAIL_R +
                             .001)), .0035, shade(POST_YELLOW, .8), "paint", 6, .8)
    coupler(m, x, 1, .7)
    coupler(m, -x, -1, .7)
    sign_w, sign_h, z0 = .5, .22, .63
    hazard_panel(m, -sign_w / 2, sign_w / 2, z0, z0 + sign_h, (-.006, .006), .015)
    for zz in (z0 + .02, z0 + sign_h - .02):
        for xx in (-.2, .2):
            m.cylinder((xx, 0., zz), "Y", .005, .016, ZINC, "metal", m.seg(10, 6))
    m.solid((-sign_w / 2, -.006, z0), (sign_w / 2, .006, z0 + sign_h))


W_LENGTH, W_DEPTH, W_HEIGHT = 1.6, .48, .8
W_BASE, W_END, W_COLOR = .23, .73, "#d2452c"
W_RECESSES = ((-.42, .26, .04, .065), (.42, .26, .04, .065))
W_CONTROL = [(-W_BASE, .032), (-W_BASE, .09), (-.165, .32), (-.15, .53), (-.165, .545), (-.165, .6), (-.14, .615),
             (-.12, .74), (-.07, W_HEIGHT), (0., W_HEIGHT)]
W_RADII = [.015, .06, .01, .006, .006, .01, .05, .03]


def water_side(m: Model, x: float, probe: float, side: int, upper: Profile) -> Profile:
    found = recess_at(W_RECESSES, probe)
    if found is not None:
        depth, height = found
        out = [(-W_BASE + depth, 0.), (-W_BASE + depth, height), (-W_BASE, height)]
    else:
        out = [(-W_BASE, 0.), (-W_BASE, .03), (-W_BASE, .032)]
    swell = .012 * math.cos(math.pi * x / (2 * W_END))
    for i, (y, z) in enumerate(upper):
        push = stable(f"{round(x * 1000)}:{side}:{i}") % 1000 / 1000 * .0005 if m.hero and i > 0 else 0.
        grow = swell * max(0., min(1., (z - .1) / .1)) * max(0., min(1., (.52 - z) / .1))
        out.append((y * (1 + grow) + push, z))
    return out


def water_profile(m: Model, x: float, probe: float, upper: Profile, inset: float = 0.) -> Profile:
    front = water_side(m, x, probe, 0, upper)
    back = water_side(m, x, probe, 1, upper)
    full = front + [(0., W_HEIGHT)] + [(-y, z) for y, z in reversed(back)]
    if inset <= 0:
        return full
    return [(math.copysign(max(abs(y) - inset, 0.), y), min(z, W_HEIGHT - inset)) for y, z in full]


def water_stations(m: Model, upper: Profile) -> list[tuple[float, Profile]]:
    rings = ((0., .028), (.008, .012))
    inner = W_END - .028
    bounds = [c + s * width / 2 for c, width, _, _ in W_RECESSES for s in (-1, 1)]
    count = m.seg(120, 8)
    grid = [-inner + 2 * inner * k / count for k in range(count + 1)]
    grid = [x for x in grid if all(abs(x - b) > .004 for b in bounds)]
    stations = [(-W_END + dx, water_profile(m, -W_END + dx, -W_END + dx, upper, inset)) for dx, inset in rings]
    for x in sorted(dict.fromkeys(grid + bounds)):
        if any(abs(x - b) < 1e-9 for b in bounds):
            stations.append((x, water_profile(m, x, x - 1e-5, upper)))
            stations.append((x, water_profile(m, x, x + 1e-5, upper)))
        else:
            stations.append((x, water_profile(m, x, x, upper)))
    stations += [(W_END - dx, water_profile(m, W_END - dx, W_END - dx, upper, inset)) for dx, inset in reversed(rings)]
    return stations


def water_paint(m: Model) -> Paint3:
    dark = shade(W_COLOR, .35)

    def paint(x: float, y: float, z: float) -> tuple[str, str] | None:
        found = recess_at(W_RECESSES, x, 1e-5)
        if found is not None and 1e-4 < z <= found[1] + 1e-4 and abs(y) < W_BASE - 1e-4:
            return dark, "plastic"
        if .546 < z < .599 and abs(y) > .15:
            return REFLECT, "label"
        if m.hero and abs(y) < .004 and z > W_HEIGHT - .002:
            return shade(W_COLOR, .8), "plastic"
        return None
    return paint


def knuckle(m: Model, x: float, z0: float, z1: float, pin: bool) -> None:
    s = 1 if x > 0 else -1
    x0, x1 = span(s * (W_END - .01), x)
    m.box((x0, -.025, z0 + .01), (x1, .025, z1 - .01), W_COLOR, "plastic", m.pick(.006, .003))
    m.cylinder((x, 0., (z0 + z1) / 2), "Z", .03, z1 - z0, W_COLOR, "plastic", m.seg(32, 10), bevel=m.pick(.005, 0.))
    m.cylinder((x, 0., z1 + .0005), "Z", .011, .002, shade(W_COLOR, .3), "plastic", m.seg(16, 8))
    m.solid((min(x0, x - .03), -.03, z0), (max(x1, x + .03), .03, z1 + (.028 if pin else 0.)))
    if pin:
        m.cylinder((x, 0., z1 + .012), "Z", .009, .024, ZINC, "metal", m.seg(14, 8))
        m.cylinder((x, 0., z1 + .025), "Z", .016, .006, ZINC, "metal", m.seg(18, 8), bevel=m.pick(.001, 0.))


def water_dressing(m: Model) -> None:
    edge = W_LENGTH / 2 - .031
    for z0, z1 in ((.1, .28), (.48, .66)):
        knuckle(m, edge, z0, z1, False)
    for z0, z1 in ((.29, .47), (.67, .77)):
        knuckle(m, -edge, z0, z1, z1 > .7)
    seg = m.seg(48, 16)
    lathe(m, [(0., W_HEIGHT - .006), (.05, W_HEIGHT - .006), (.05, W_HEIGHT), (.046, W_HEIGHT + .002),
              (.042, W_HEIGHT + .002), (.042, W_HEIGHT + .01), (.038, W_HEIGHT + .012), (0., W_HEIGHT + .012)], seg,
          "#e8e2d4", "plastic", (-.4, 0.))
    lathe(m, [(0., W_HEIGHT - .002), (.035, W_HEIGHT - .002), (.035, W_HEIGHT + .004), (.027, W_HEIGHT + .004),
              (.027, W_HEIGHT + .001), (0., W_HEIGHT + .001)], m.seg(32, 10), shade(W_COLOR, .3), "plastic", (.4, 0.))
    lathe(m, [(0., .055), (.03, .055), (.03, .059), (.02, .062), (0., .062)], m.seg(24, 8), "#e8e2d4", "plastic",
          matrix=Matrix.Translation((.62, -W_BASE + .055, .05)) @ Matrix.Rotation(math.pi / 2, 4, "X"))
    if not m.hero:
        return
    for k in range(24):
        a = math.tau * k / 24
        m.block((.006, .003, .008), Matrix.Translation((-.4 + math.cos(a) * .042, math.sin(a) * .042, W_HEIGHT + .006))
                @ Matrix.Rotation(a, 4, "Z"), "#d8d1c2", "plastic")
    for side in (water_side_frame(False), water_side_frame(True)):
        m.plate(side, -.2, .02, .2, .1, -.0015, 0., shade(W_COLOR, 1.08), "plastic", .002)
        m.digits(side, -.15, .035, "1600", .045, -.0015, shade(W_COLOR, .72))


def water_side_frame(back: bool) -> Side:
    y0, z0, y1, z1 = .14, .615, .12, .74
    length = math.hypot(y0 - y1, z1 - z0)
    v = Vector((0., (y0 - y1) / length, (z1 - z0) / length))
    n = Vector((0., -v.z, v.y))
    if back:
        return Side(Vector((0., y0, z0)), Vector((-1., 0., 0.)), Vector((0., -v.y, v.z)), Vector((0., -n.y, n.z)),
                    W_END)
    return Side(Vector((0., -y0, z0)), Vector((1., 0., 0.)), v, n, W_END)


def barrier_water(m: Model, w: float, d: float, h: float) -> None:
    dense, _ = curve(W_CONTROL, W_RADII, m.seg(4, 1), m.pick(.014, 1.))
    upper = dense[1:-1]
    loft(m, water_stations(m, upper), W_COLOR, "plastic", water_paint(m))
    water_dressing(m)
    for z0, z1, y in ((0., .09, W_BASE), (.09, .3, .19), (.3, .62, .16), (.62, W_HEIGHT, .11)):
        m.solid((-W_END, -y, z0), (W_END, y, z1))


YARD_GATE = 4.5
LEAF_LO, LEAF_HI, LEAF_Y = .1, 2.0, .025
AMBER_GLOW = "#ffae48"


def square_post(m: Model, x: float, y: float, top: float, plate_y: tuple[float, float]) -> None:
    r = .04
    m.box((x - .08, plate_y[0], 0.), (x + .08, plate_y[1], .01), GALV, "galvanised", m.pick(.002, .0015))
    m.box((x - r, y - r, .01), (x + r, y + r, top), GALV, "galvanised", m.pick(.004, .002))
    m.box((x - r - .003, y - r - .003, top), (x + r + .003, y + r + .003, top + .012), GALV_DARK, "galvanised",
          m.pick(.003, .002))
    if m.hero:
        for sx in (-1, 1):
            for py in plate_y:
                anchor(m, x + sx * .06, py + (.014 if py == plate_y[0] else -.014), .01)
    m.solid((x - r, y - r, 0.), (x + r, y + r, top + .012))
    m.solid((x - .08, plate_y[0], 0.), (x + .08, plate_y[1], .01))


def guide_rollers(m: Model, x: float) -> None:
    m.box((x - .03, -.09, 2.06), (x + .03, .036, 2.08), GALV_DARK, "galvanised", m.pick(.002, .0015))
    m.cylinder((x, -.058, 2.022), "Z", .025, .05, "#2b3238", "rubber", m.seg(28, 10), bevel=m.pick(.003, 0.))
    m.cylinder((x, -.058, 2.054), "Z", .008, .012, ZINC, "metal", m.seg(12, 6))
    m.box((x - .03, .026, 1.99), (x + .03, .035, 2.06), "#2b3238", "rubber", m.pick(.002, 0.))
    if m.hero:
        for dx in (-.018, .018):
            m.bolt(Vector((x + dx, -.07, 2.08)), UP, ZINC, .8)
    m.solid((x - .03, -.09, 1.99), (x + .03, .036, 2.08))


def leaf_frame(m: Model, x0: float, x1: float) -> None:
    y = LEAF_Y
    bevel = m.pick(.003, .002)
    m.box((x0, -y, LEAF_LO), (x1, y, LEAF_LO + .1), GALV, "galvanised", bevel)
    m.box((x0, -y, LEAF_HI - .05), (x1, y, LEAF_HI), GALV, "galvanised", bevel)
    for xa in (x0, x1 - .05):
        m.box((xa, -y, LEAF_LO + .1), (xa + .05, y, LEAF_HI - .05), GALV, "galvanised", bevel)
    posts = 3
    for k in range(1, posts + 1):
        xm = x0 + (x1 - x0) * k / (posts + 1)
        m.box((xm - .02, -.02, LEAF_LO + .1), (xm + .02, .02, LEAF_HI - .05), GALV, "galvanised", bevel)
    pitch = .11 if not m.far else .33
    bars = int((x1 - x0 - .1) / pitch)
    uprights = [x0 + (x1 - x0) * k / (posts + 1) for k in range(1, posts + 1)]
    for k in range(bars):
        xb = x0 + .05 + (x1 - x0 - .1) * (k + .5) / bars
        if any(abs(xb - xm) < .035 for xm in uprights):
            continue
        strand(m, (xb, 0., LEAF_LO + .1), (xb, 0., LEAF_HI - .05), .01, GALV, "galvanised", 10)
    if m.hero:
        for xb in (x0 + .025, x1 - .025):
            m.box((xb - .022, -y - .0005, LEAF_HI - .002), (xb + .022, y + .0005, LEAF_HI + .002), GALV_DARK,
                  "galvanised")
    for xa in (x0 + .025, (x0 + x1) / 2, x1 - .025):
        m.box((xa - .012, -.012, LEAF_HI), (xa + .012, .012, BARB_Z[-1] - .03), GALV, "galvanised", m.pick(.002, 0.))
    for z in (2.08, 2.17, 2.26):
        barbed(m, x0, x1, z - .03)


def track_and_wheels(m: Model, x0: float, x1: float, wheels: list[float]) -> None:
    m.prism([(-.022, 0.), (.022, 0.), (.003, .03), (-.003, .03)], x0, x1, "#5d666c", "metal", axis="X")
    if m.hero:
        k = int((x1 - x0) / .5)
        for i in range(k + 1):
            xa = x0 + .05 + (x1 - x0 - .1) * i / max(1, k)
            m.box((xa - .03, -.045, 0.), (xa + .03, .045, .004), "#4b5359", "metal", .001)
            for sy in (-1, 1):
                m.bolt(Vector((xa, sy * .034, .004)), UP, BOLT, .8)
    for xw in wheels:
        profile = [(0., -.02), (.05, -.02), (.05, -.008), (.034, 0.), (.05, .008), (.05, .02), (0., .02)]
        if m.hero:
            profile = [(0., -.02), (.044, -.02), (.05, -.016), (.05, -.008), (.036, -.001), (.036, .001),
                       (.05, .008), (.05, .016), (.044, .02), (0., .02)]
        lathe(m, profile, m.seg(40, 12), "#3d454b", "metal",
              matrix=Matrix.Translation((xw, 0., .066)) @ Matrix.Rotation(-math.pi / 2, 4, "X"))
        m.cylinder((xw, 0., .066), "Y", .012, .07, ZINC, "metal", m.seg(16, 8))
        for sy in (-1, 1):
            m.box((xw - .045, sy * .027 - .003, .06), (xw + .045, sy * .027 + .003, LEAF_LO + .02), GALV_DARK,
                  "galvanised", m.pick(.002, 0.))
            if m.hero:
                m.bolt(Vector((xw, sy * .03, .066)), Vector((0., float(sy), 0.)), ZINC, 1.)


def rack(m: Model, x0: float, x1: float) -> None:
    m.box((x0, LEAF_Y, .112), (x1, LEAF_Y + .016, .136), "#4a4f53", "metal", m.pick(.001, 0.))
    if not m.hero:
        return
    count = int((x1 - x0) / .0126)
    for k in range(count):
        xt = x0 + (k + .5) * (x1 - x0) / count
        m.prism([(xt - .004, .112), (xt + .004, .112), (xt + .0015, .104), (xt - .0015, .104)], LEAF_Y, LEAF_Y + .016,
                "#4a4f53", "metal", axis="Y")
    for k in range(int((x1 - x0) / .25)):
        m.screw(Vector((x0 + .12 + k * .25, LEAF_Y + .016, .124)), BACK)


def gate_motor(m: Model, x: float) -> None:
    m.box((x - .2, .03, 0.), (x + .2, .12, .04), CONCRETE, "concrete", m.pick(.006, .003))
    m.box((x - .17, .045, .04), (x + .17, .118, .32), "#3a4752", "paint", m.pick(.008, .004))
    m.box((x - .16, .044, .3), (x + .16, .118, .345), "#2c3740", "paint", m.pick(.012, .005))
    m.cylinder((x - .1, .036, .1), "Y", .022, .02, "#2a2f33", "metal", m.seg(24, 10))
    m.cylinder((x - .1, .042, .1), "Y", .008, .01, ZINC, "metal", m.seg(12, 6))
    m.solid((x - .2, .03, 0.), (x + .2, .12, .345))
    if not m.hero:
        return
    for k in range(12):
        a = math.tau * k / 12
        m.block((.006, .02, .008), Matrix.Translation((x - .1 + math.cos(a) * .024, .036, .1 + math.sin(a) * .024)) @
                Matrix.Rotation(-a, 4, "Y"), "#2a2f33", "metal")
    back = Side(Vector((0., .118, 0.)), Vector((-1., 0., 0.)), UP, BACK, .2)
    m.louvres(back, -x - .12, .1, -x + .02, .22, -.0005, 6, "#3a4752", "#232c33")
    m.label_plate(back, -x + .05, .2, -x + .15, .27, -.0005, HAZARD_YELLOW, INK, 3, "rivet", 7)
    m.cylinder((x + .1, .1185, .14), "Y", .012, .003, CHROME_DULL, "metal", 16)
    m.box((x + .097, .12, .136), (x + .103, .1205, .144), BLACK, "metal")
    m.box((x - .171, .0445, .2), (x + .171, .1185, .203), "#26313a", "paint")


def safety_edge(m: Model, x: float) -> None:
    count = m.seg(12, 6)
    span_z = LEAF_HI - .05 - (LEAF_LO + .1)
    for k in range(count):
        z0 = LEAF_LO + .1 + span_z * k / count
        color = HAZARD_YELLOW if k % 2 == 0 else BLACK
        m.box((x, -.03, z0), (x + .014, .03, z0 + span_z / count), color, "rubber", m.pick(.004, .002))


def fence_chain_gate(m: Model, w: float, d: float, h: float) -> None:
    half = w / 2
    chain_stub(m, -half)
    chain_stub(m, half)
    guide = -half + .34
    receiver = half - .2
    square_post(m, guide, .075, 2.15, (.03, .12))
    square_post(m, receiver, 0., 2.15, (-.08, .08))
    guide_rollers(m, guide)
    x0, x1 = -half + .12, receiver - .04 - .026
    leaf_frame(m, x0, x1)
    safety_edge(m, x1)
    m.box((receiver - .04 - .012, -.045, .9), (receiver - .04, .045, 1.2), GALV_DARK, "galvanised", m.pick(.002, 0.))
    for sy in (-1, 1):
        m.box((receiver - .1, sy * .045 - .004, .9), (receiver - .04, sy * .045 + .004, 1.2), GALV_DARK, "galvanised",
              m.pick(.002, 0.))
    m.box((receiver - .052, -.02, 1.0), (receiver - .045, .02, 1.1), BLACK, "rubber")
    track_and_wheels(m, -half + .1, receiver - .05, [x0 + .35, x1 - .35])
    rack(m, x0 + .05, x1 - .05)
    gate_motor(m, guide + .3)
    warning_sign(m, (x0 + x1) / 2, 1.45, -.014, .012)
    m.cylinder((guide, .075, 2.19), "Z", .03, .044, AMBER_GLOW, "glow", m.seg(24, 10))
    m.cylinder((guide, .075, 2.165), "Z", .034, .01, "#2b3238", "plastic", m.seg(24, 10))
    m.box((guide + .04, .06, .48), (guide + .065, .09, .56), BLACK, "plastic", m.pick(.003, 0.))
    m.box((receiver - .015, .04, .48), (receiver + .015, .065, .56), BLACK, "plastic", m.pick(.003, 0.))
    m.solid((x0, -.03, .01), (x1 + .014, .03, 2.25))
    m.solid((-half + .1, -.022, 0.), (receiver - .05, .022, .03))
    m.solid((x0, LEAF_Y, .1), (x1, LEAF_Y + .016, .14))


MESH_SIZE = (MESH_PITCH, MESH_DEPTH, MESH_HEIGHT)
CHAIN_SIZE = (CHAIN_PITCH, CHAIN_DEPTH, CHAIN_HEIGHT)
FENCE_STRETCH = ((.9, .9, .9), (1.1, 1.1, 1.1))


def mesh_module(joins: list[str], pitch: float = MESH_PITCH) -> dict[str, object]:
    return {"pitch": [pitch, MESH_DEPTH], "joins": joins, "profile": "fence_mesh"}


def chain_module(joins: list[str], pitch: float = CHAIN_PITCH) -> dict[str, object]:
    return {"pitch": [pitch, CHAIN_DEPTH], "joins": joins, "profile": "fence_chain"}


SPECS = (
    Spec("fence_mesh_panel", "module", "warehouse", MESH_SIZE, fence_mesh, "fence", "mesh_fence", "panel",
         FENCE_STRETCH, options=(("sign", True),),
         repeat={"axis": "w", "pitch": MESH_PITCH, "start": "fence_mesh_start", "end": "fence_mesh_end"},
         module=mesh_module(["-x", "+x"])),
    Spec("fence_mesh_start", "module", "warehouse", MESH_SIZE, fence_mesh, None, "mesh_fence", "start_post",
         FENCE_STRETCH, options=(("ends", "start"),), module=mesh_module(["+x"])),
    Spec("fence_mesh_end", "module", "warehouse", MESH_SIZE, fence_mesh, None, "mesh_fence", "end_post",
         FENCE_STRETCH, options=(("ends", "end"),), module=mesh_module(["-x"])),
    Spec("fence_mesh_gate", "module", "warehouse", (GATE_PITCH, MESH_DEPTH, MESH_HEIGHT), fence_mesh_gate, "fence",
         "mesh_fence", "swing_gate", FENCE_STRETCH, module=mesh_module(["-x", "+x"], GATE_PITCH)),
    Spec("fence_chain_panel", "module", "yard", CHAIN_SIZE, fence_chain, "fence", "chain_fence", "panel",
         FENCE_STRETCH,
         repeat={"axis": "w", "pitch": CHAIN_PITCH, "start": "fence_chain_start", "end": "fence_chain_end"},
         module=chain_module(["-x", "+x"])),
    Spec("fence_chain_gate", "module", "yard", (YARD_GATE, CHAIN_DEPTH, CHAIN_HEIGHT), fence_chain_gate, "fence",
         "chain_fence", "sliding_gate", FENCE_STRETCH, module=chain_module(["-x", "+x"], YARD_GATE)),
    Spec("fence_chain_start", "module", "yard", CHAIN_SIZE, fence_chain, None, "chain_fence", "start_post",
         FENCE_STRETCH, options=(("ends", "start"),), module=chain_module(["+x"])),
    Spec("fence_chain_end", "module", "yard", CHAIN_SIZE, fence_chain, None, "chain_fence", "end_post",
         FENCE_STRETCH, options=(("ends", "end"),), module=chain_module(["-x"])),
    Spec("barrier_jersey", "structure", "yard", (J_LENGTH, J_DEPTH, J_HEIGHT + .003), barrier_jersey, "barrier",
         "jersey_barrier", "concrete", ((.9, .95, .95), (1.1, 1.05, 1.05)),
         repeat={"axis": "w", "pitch": J_LENGTH, "start": None, "end": None}),
    Spec("barrier_bollard", "structure", "warehouse", (B_PLATE, B_PLATE, 1.1), barrier_bollard, "barrier",
         "steel_bollard", "yellow", ((.9, .9, .9), (1.1, 1.1, 1.1))),
    Spec("barrier_cone", "structure", "yard", (.36, .36, .75), barrier_cone, "barrier", "traffic_cone", "orange",
         ((.9, .9, .9), (1.1, 1.1, 1.1))),
    Spec("barrier_pedestrian", "structure", "warehouse", (2.0, .5, 1.0), barrier_pedestrian, "barrier",
         "pedestrian_barrier", "hazard_rails", ((.9, .9, .9), (1.1, 1.1, 1.1)),
         repeat={"axis": "w", "pitch": 2.0, "start": None, "end": None}),
    Spec("barrier_water", "structure", "yard", (W_LENGTH, W_DEPTH, W_HEIGHT + .012), barrier_water, "barrier",
         "water_barrier", "red_plastic", ((.9, .95, .95), (1.1, 1.05, 1.05)),
         repeat={"axis": "w", "pitch": W_LENGTH, "start": None, "end": None}),
)
