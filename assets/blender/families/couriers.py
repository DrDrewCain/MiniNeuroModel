from __future__ import annotations

import math
from typing import Callable, Dict, List, Tuple, Union

import bmesh
from mathutils import Matrix, Vector

from families.delivery import bridge, ring_verts, smoothed
from minimac_kit import Model, Side, Spec, basis

Level = Tuple[float, float, float, float]
Section = Tuple[float, float, float, float, float]
Size = Tuple[float, float, float]
Point = Tuple[float, float, float]
Rig = Dict[str, Union[str, Tuple[str, ...]]]

SHELL = "#e9ece8"
LOWER = "#a9b2b5"
FLEET = "#2f5fb3"
GRAPHITE = "#2b3136"
CHARCOAL = "#3a4248"
CARBON = "#22272b"
STEEL = "#8d979d"
RUBBER = "#1b2329"
LINER = "#4b545a"
LENS = "#101418"
OPTIC = "#33475a"
WARM = "#fff1c2"
TAIL = "#b84a36"
BEACON = "#ffa830"
REFLECTOR = "#d4801c"
FLAG = "#d6e85a"
INK = "#1d2a33"

TRUNK_Z = .535
TRUNK_TOP = .615
HIP_X = .33
HOUSING_Y = .18
LEG_Y = .235
THIGH = .30
SHIN = .33
FOOT_R = .035
THIGH_REST = 40.
SHIN_REST = 35.
CRADLE_X = .29
CRADLE_CX = -.185
CRADLE_REAR = CRADLE_CX - CRADLE_X
CRADLE_FRONT = CRADLE_CX + CRADLE_X
CRADLE_Y = .272
CRADLE_BASE = .636
CRADLE_FLOOR = .65
CRADLE_WALL = .15
WALL = .012
GATE = .19
CRADLE_PIVOT = Vector((CRADLE_REAR, 0., .64))
GATE_PIVOT = Vector((CRADLE_REAR - .006, 0., .645))
MAST = Vector((.36, .12, TRUNK_TOP))
MAST_TOP = 1.16
FLEET_NUMBER = "0611"
FAMILY = "couriers"
WALKER = "walker_courier"
CARRIES = ("delivery_carton_small", "delivery_carton_medium")
LEGS = ("fl", "fr", "rl", "rr")
WALKER_PARTS = ("body", "cradle", "gate") + tuple(f"{p}_{leg}" for leg in LEGS for p in ("thigh", "shin"))
RANGES = {"cradle": "0,30", "gate": "0,95", "thigh_f": "-30,30", "shin_f": "-20,30", "thigh_r": "-30,30",
          "shin_r": "-60,20"}


def detail(m: Model, hero: int, room: int, far: int) -> int:
    if m.far:
        return far
    return hero if m.hero else room


def cuboid(m: Model, a: Point, b: Point, color: str, part: str, bevel: float = 0.) -> None:
    lo = (min(a[0], b[0]), min(a[1], b[1]), min(a[2], b[2]))
    hi = (max(a[0], b[0]), max(a[1], b[1]), max(a[2], b[2]))
    m.box(lo, hi, color, part, bevel)


def ahead(leg: str) -> float:
    return 1. if leg[0] == "f" else -1.


def lateral(leg: str) -> float:
    return 1. if leg[1] == "l" else -1.


def pointing(degrees: float) -> Vector:
    a = math.radians(degrees)
    return Vector((math.sin(a), 0., -math.cos(a)))


def hip(leg: str) -> Vector:
    return Vector((ahead(leg) * HIP_X, lateral(leg) * LEG_Y, TRUNK_Z))


def thigh_rest(leg: str) -> float:
    return -ahead(leg) * THIGH_REST


def shin_rest(leg: str) -> float:
    return ahead(leg) * SHIN_REST


def knee(leg: str) -> Vector:
    return hip(leg) + pointing(thigh_rest(leg)) * THIGH


def foot(leg: str) -> Vector:
    return knee(leg) + pointing(shin_rest(leg)) * SHIN


def lay(m: Model, rings: List[Level], offsets: List[float], frame: Matrix, color: str, part: str, corners: int) -> None:
    piece = bmesh.new()
    loops = [ring_verts(piece, ring, corners, offset, 0.) for ring, offset in zip(rings, offsets)]
    for low, high in zip(loops, loops[1:]):
        bridge(piece, low, high)
    piece.faces.new(list(reversed(loops[0])))
    piece.faces.new(loops[-1])
    bmesh.ops.transform(piece, matrix=frame, verts=list(piece.verts))
    bmesh.ops.recalc_face_normals(piece, faces=list(piece.faces))
    start = len(m.bm.faces)
    m.merge(piece, color, part)
    smoothed(m, start)


def along_x() -> Matrix:
    return basis(Vector((0., 0., 1.)), Vector((1., 0., 0.)))


def limb_frame(a: Vector, b: Vector) -> Matrix:
    z = (b - a).normalized()
    return Matrix.Translation(a) @ basis(Vector((0., 1., 0.)).cross(z), z)


def corner_count(m: Model) -> int:
    return detail(m, 6, 2, 1)


def round_count(m: Model) -> int:
    return detail(m, 48, 16, 5)


def trunk_sections(m: Model) -> List[Section]:
    full = [(-.455, .05, .11, .02, .545), (-.44, .07, .15, .04, .54), (-.4, .08, .165, .05, .535),
            (.38, .08, .165, .05, .535), (.43, .074, .155, .045, .54), (.455, .058, .13, .03, .548)]
    return [full[i] for i in (0, 2, 3, 5)] if m.far else full


def side_face(side: float, y: float) -> Side:
    return Side(Vector((0., side * y, 0.)), Vector((-side, 0., 0.)), Vector((0., 0., 1.)), Vector((0., side, 0.)), 0.)


def trunk(m: Model) -> None:
    sections = trunk_sections(m)
    rings = [(x, hz, hy, r) for x, hz, hy, r, _ in sections]
    lay(m, rings, [zc for *_, zc in sections], along_x(), SHELL, "plastic", corner_count(m))
    m.box((-.39, -.168, .455), (.37, .168, .49), LOWER, "plastic", m.pick(.006, .003))
    if m.far:
        return
    m.box((-.38, -.1665, .512), (.36, .1665, .526), FLEET, "paint")
    m.box((-.3, -.11, .443), (.3, .11, .455), GRAPHITE, "plastic", m.pick(.004, 0.))
    for side in (-1., 1.):
        trunk_vents(m, side)
        m.digits(side_face(side, .1665), -.05, .494, FLEET_NUMBER, .016, -.001, INK)
        trunk_bolts(m, side)


def trunk_vents(m: Model, side: float) -> None:
    face = side_face(side, .1665)
    count = detail(m, 7, 4, 0)
    for k in range(count):
        u = -.2 + .4 * k / max(1, count - 1)
        m.plate(face, u - .012, .54, u + .012, .585, -.0015, .002, GRAPHITE, "plastic")


def trunk_bolts(m: Model, side: float) -> None:
    if not m.hero:
        return
    for k in range(10):
        x = -.36 + .72 * k / 9
        m.bolt(Vector((x, side * .168, .472)), Vector((0., side, 0.)), size=.8)


def hip_housing(m: Model, leg: str) -> None:
    centre = Vector((ahead(leg) * HIP_X, lateral(leg) * HOUSING_Y, TRUNK_Z))
    m.cylinder(centre, "Y", .066, .07, GRAPHITE, "metal", round_count(m), m.pick(.006, .003))
    if m.far:
        return
    m.cylinder(centre + Vector((0., lateral(leg) * .036, 0.)), "Y", .05, .004, CHARCOAL, "metal", round_count(m))
    if not m.hero:
        return
    for k in range(8):
        a = math.tau * k / 8
        point = centre + Vector((.056 * math.cos(a), lateral(leg) * .035, .056 * math.sin(a)))
        m.bolt(point, Vector((0., lateral(leg), 0.)), size=.7)


def sensor_head(m: Model) -> None:
    m.box((.43, -.12, .5), (.515, .12, .598), SHELL, "plastic", m.pick(.02, .012))
    m.box((.505, -.1, .54), (.52, .1, .585), LENS, "plastic", m.pick(.006, .003))
    for y in (-.085, .085):
        if m.far:
            m.box((.508, y - .014, .5), (.52, y + .014, .526), WARM, "glass")
            continue
        m.cylinder((.512, y, .513), "X", .014, .008, WARM, "glass", detail(m, 32, 12, 5))
    if m.far:
        return
    for y in (-.06, .06):
        m.cylinder((.521, y, .5625), "X", .012, .006, CARBON, "plastic", detail(m, 32, 12, 5))
        m.cylinder((.524, y, .5625), "X", .007, .002, OPTIC, "plastic", detail(m, 24, 10, 5))
    for side in (-1., 1.):
        cuboid(m, (.33, side * .166, .55), (.4, side * .172, .585), LENS, "plastic", m.pick(.003, 0.))


def tail(m: Model) -> None:
    m.box((-.47, -.11, .51), (-.445, .11, .57), GRAPHITE, "plastic", m.pick(.008, .004))
    for y in (-.075, .075):
        m.box((-.476, y - .022, .53), (-.468, y + .022, .552), TAIL, "glass", m.pick(.003, 0.))
    rear_camera(m)


def rear_camera(m: Model) -> None:
    if m.far:
        return
    m.box((-.474, -.032, .526), (-.468, .032, .556), LENS, "plastic", m.pick(.003, 0.))
    m.cylinder((-.4755, -.012, .541), "X", .009, .004, CARBON, "plastic", detail(m, 32, 12, 5))
    m.cylinder((-.4775, -.012, .541), "X", .0055, .002, OPTIC, "plastic", detail(m, 24, 10, 5))
    m.cylinder((-.4755, .016, .541), "X", .006, .004, CARBON, "plastic", detail(m, 24, 10, 5))


def lidar(m: Model) -> None:
    m.cylinder((.38, 0., TRUNK_TOP + .024), "Z", .045, .048, CARBON, "plastic", round_count(m))
    if m.far:
        return
    m.cylinder((.38, 0., TRUNK_TOP + .006), "Z", .05, .012, GRAPHITE, "metal", round_count(m))
    m.cylinder((.38, 0., TRUNK_TOP + .05), "Z", .049, .008, GRAPHITE, "metal", round_count(m))


def mast(m: Model) -> None:
    m.rod(MAST, Vector((MAST.x, MAST.y, MAST_TOP - .03)), .006, CHARCOAL, "metal", detail(m, 12, 6, 3))
    m.cylinder((MAST.x, MAST.y, MAST_TOP - .02), "Z", .014, .03, BEACON, "glow", detail(m, 24, 10, 5))
    flag = [(MAST.x - .005, 1.0), (MAST.x - .16, 1.05), (MAST.x - .005, 1.11)]
    m.prism(flag, MAST.y - .002, MAST.y + .002, FLAG, "fabric", "Y")
    if m.far:
        return
    m.cylinder(MAST + Vector((0., 0., .012)), "Z", .022, .024, GRAPHITE, "metal", detail(m, 24, 10, 5))


def rails(m: Model) -> None:
    if m.far:
        return
    for y in (-.12, .12):
        m.box((CRADLE_REAR + .04, y - .016, TRUNK_TOP - .004), (CRADLE_FRONT - .01, y + .016, CRADLE_BASE), GRAPHITE,
              "metal", m.pick(.003, 0.))
    for y in (-.2, .2):
        m.box((CRADLE_REAR - .015, y - .02, .55), (CRADLE_REAR + .02, y + .02, CRADLE_PIVOT.z), CHARCOAL, "metal",
              m.pick(.003, 0.))
        m.cylinder((CRADLE_REAR, y, CRADLE_PIVOT.z), "Y", .01, .05, STEEL, "metal", detail(m, 16, 8, 4))


def handle(m: Model) -> None:
    if m.far:
        return
    low, high = TRUNK_TOP - .004, TRUNK_TOP + .045
    path = [Vector((.15, 0., low)), Vector((.17, 0., high)), Vector((.29, 0., high)), Vector((.31, 0., low))]
    m.tube(path, .01, GRAPHITE, "rubber", detail(m, 16, 8, 4))


def body(m: Model) -> None:
    trunk(m)
    handle(m)
    for leg in LEGS:
        hip_housing(m, leg)
    sensor_head(m)
    tail(m)
    lidar(m)
    mast(m)
    rails(m)


def thigh(m: Model, leg: str) -> None:
    a, b, y = hip(leg), knee(leg), lateral(leg)
    m.cylinder(a, "Y", .058, .04, CHARCOAL, "metal", round_count(m), m.pick(.004, .002))
    length = (b - a).length
    rings = [(-.02, .046, .032, .014), (.04, .05, .034, .016), (length * .55, .04, .03, .013),
             (length - .02, .034, .026, .011), (length + .01, .03, .024, .01)]
    kept = [rings[i] for i in (1, 3)] if m.far else rings
    lay(m, kept, [0.] * len(kept), limb_frame(a, b), SHELL, "plastic", corner_count(m))
    m.cylinder(b, "Y", .04, .05, CHARCOAL, "metal", round_count(m), m.pick(.004, .002))
    if m.far:
        return
    m.cylinder(a + Vector((0., y * .022, 0.)), "Y", .042, .006, SHELL, "plastic", round_count(m))
    band = [(.07, .049, .0335, .016), (.11, .0475, .0335, .016)]
    lay(m, band, [0., 0.], limb_frame(a, b), FLEET, "paint", corner_count(m))
    m.cylinder(b + Vector((0., y * .027, 0.)), "Y", .028, .005, STEEL, "metal", round_count(m))
    if m.hero:
        cable = [a + (b - a) * t + pointing(thigh_rest(leg) + 90. * ahead(leg)) * .042 for t in (.18, .5, .82)]
        m.tube(cable, .006, CARBON, "rubber", 12)


def shin(m: Model, leg: str) -> None:
    a, b = knee(leg), foot(leg)
    m.cylinder(a, "Y", .032, .058, GRAPHITE, "metal", round_count(m), m.pick(.003, .0015))
    length = (b - a).length
    rings = [(-.01, .028, .022, .01), (.05, .032, .023, .012), (length * .6, .024, .019, .009),
             (length - .04, .018, .016, .007), (length - .02, .019, .016, .008)]
    kept = [rings[i] for i in (1, 3)] if m.far else rings
    lay(m, kept, [0.] * len(kept), limb_frame(a, b), CARBON, "plastic", corner_count(m))
    m.sphere(b, FOOT_R, RUBBER, "rubber", detail(m, 48, 14, 4))
    if m.far:
        return
    m.cylinder(a + (b - a) * ((length - .03) / length), b - a, .022, .014, GRAPHITE, "metal", round_count(m))
    if m.hero:
        for k in range(10):
            angle = math.tau * k / 10
            m.sphere(b + Vector((math.cos(angle) * .03, math.sin(angle) * .03, -.012)), .006, RUBBER, "rubber", 10)


def cradle_walls(m: Model, top: float) -> None:
    rear, front, y, floor = CRADLE_REAR, CRADLE_FRONT, CRADLE_Y, CRADLE_FLOOR
    for side in (-1., 1.):
        cuboid(m, (rear, side * (y - WALL), floor), (front, side * y, top), SHELL, "plastic", m.pick(.003, .0015))
        rim = m.pick(.003, 0.)
        cuboid(m, (rear, side * y - .007, top), (front, side * y + .007, top + .012), FLEET, "plastic", rim)
    m.box((front - WALL, -y, floor), (front, y, top), SHELL, "plastic", m.pick(.003, .0015))
    m.box((front - .007, -y, top), (front + .007, y, top + .012), FLEET, "plastic", m.pick(.003, 0.))


def cradle_livery(m: Model) -> None:
    for side in (-1., 1.):
        face = side_face(side, CRADLE_Y + .0005)
        centre = -side * CRADLE_CX
        m.digits(face, centre - .08, CRADLE_FLOOR + .045, FLEET_NUMBER, .055, -.001, INK)
        m.plate(face, centre - .25, CRADLE_FLOOR + .02, centre + .25, CRADLE_FLOOR + .026, -.0012, .001, FLEET, "paint")
        if m.hero:
            for k in range(7):
                x = CRADLE_REAR + .03 + k * (2 * CRADLE_X - .06) / 6
                m.bolt(Vector((x, side * (CRADLE_Y + .0005), CRADLE_FLOOR + .118)), Vector((0., side, 0.)), size=.7)


def cradle(m: Model) -> None:
    rear, front, y, floor = CRADLE_REAR, CRADLE_FRONT, CRADLE_Y, CRADLE_FLOOR
    base = TRUNK_TOP - .004 if m.far else CRADLE_BASE
    m.box((rear, -y, base), (front, y, floor), SHELL, "plastic", m.pick(.004, .002))
    cradle_walls(m, floor + CRADLE_WALL)
    if m.far:
        return
    m.box((rear + .004, -y + WALL, floor), (front - WALL, y - WALL, floor + .004), LINER, "plastic")
    cradle_livery(m)
    ribs = detail(m, 13, 5, 0)
    for k in range(ribs):
        rib = rear + .03 + k * (2 * CRADLE_X - .07) / (ribs - 1)
        m.box((rib - .004, -y + .02, floor + .004), (rib + .004, y - .02, floor + .008), LINER, "plastic")


def gate(m: Model) -> None:
    x = GATE_PIVOT.x
    lo, hi = GATE_PIVOT.z, GATE_PIVOT.z + GATE
    inner = CRADLE_Y - .004
    m.box((x - .007, -inner, lo), (x + .007, inner, hi), SHELL, "plastic", m.pick(.003, .0015))
    m.box((x - .009, -inner, hi - .014), (x + .009, inner, hi), FLEET, "plastic", m.pick(.003, 0.))
    if m.far:
        return
    for y in (-.07, .07):
        cuboid(m, (x - .03, y - .006, hi - .07), (x - .007, y + .006, hi - .04), GRAPHITE, "plastic")
    m.box((x - .034, -.08, hi - .07), (x - .026, .08, hi - .055), GRAPHITE, "plastic", m.pick(.003, 0.))
    for y in (-.16, 0., .16):
        m.cylinder((x, y, lo), "Y", .009, .06, STEEL, "metal", detail(m, 16, 8, 4))
    face = Side(Vector((x - .0075, 0., 0.)), Vector((0., 1., 0.)), Vector((0., 0., 1.)), Vector((-1., 0., 0.)), 0.)
    m.plate(face, -.2, lo + .05, .2, lo + .056, -.0012, .001, FLEET, "paint")
    for u in (-.2, .17):
        m.plate(face, u, lo + .1, u + .03, lo + .16, -.0012, .001, REFLECTOR, "paint")


def walker_pivot(part: str) -> Vector:
    if part == "body":
        return Vector((0., 0., TRUNK_Z))
    if part == "cradle":
        return CRADLE_PIVOT.copy()
    if part == "gate":
        return GATE_PIVOT.copy()
    leg = part[-2:]
    return hip(leg) if part.startswith("thigh") else knee(leg)


def walker_parent(part: str) -> str:
    if part == "body":
        return WALKER
    if part == "gate":
        return f"{WALKER}_cradle"
    if part.startswith("shin"):
        return f"{WALKER}_thigh_{part[-2:]}"
    return f"{WALKER}_body"


def walker_draw(m: Model, part: str) -> None:
    if part == "body":
        body(m)
        return
    if part == "cradle":
        cradle(m)
        return
    if part == "gate":
        gate(m)
        return
    if part.startswith("thigh"):
        thigh(m, part[-2:])
        return
    shin(m, part[-2:])


def walker_solids(m: Model) -> None:
    m.solid((-.5, -CRADLE_Y - .01, .44), (.53, CRADLE_Y + .01, CRADLE_FLOOR + CRADLE_WALL + .02))
    m.solid((-.43, -.29, 0.), (.43, .29, .6))
    m.solid((.16, .09, .6), (.4, .15, MAST_TOP))


def walker_whole(m: Model, w: float, d: float, h: float) -> None:
    m.raw = True
    for part in WALKER_PARTS:
        walker_draw(m, part)
    walker_solids(m)


def walker_part(part: str) -> Callable[..., None]:
    def build(m: Model, w: float, d: float, h: float) -> None:
        m.raw = True
        walker_draw(m, part)
        bmesh.ops.translate(m.bm, vec=-walker_pivot(part), verts=list(m.bm.verts))
    return build


def measured(build: Callable[..., None]) -> Size:
    m = Model("room", 0.)
    build(m, 0., 0., 0.)
    points = [v.co for v in m.bm.verts]
    lo = [min(p[i] for p in points) for i in range(3)]
    hi = [max(p[i] for p in points) for i in range(3)]
    m.bm.free()
    return round(hi[0] - lo[0], 4), round(hi[1] - lo[1], 4), round(hi[2] - lo[2], 4)


def three(point: Vector) -> str:
    return ",".join(f"{round(v, 4) + 0.:.4f}" for v in (point.x, point.z, -point.y))


def seat() -> Vector:
    return Vector((CRADLE_CX - WALL / 2, 0., CRADLE_FLOOR + .004)) - CRADLE_PIVOT


def walker_rig(part: str) -> Rig:
    rig: Rig = {"part_of": WALKER, "parent": walker_parent(part), "pivot": three(walker_pivot(part))}
    joint = part[:-1] if part.startswith(("thigh", "shin")) else part
    if joint in RANGES:
        rig["range"] = RANGES[joint]
    if part == "cradle":
        rig["seat"] = three(seat())
    if part.startswith("thigh"):
        rig["knee"] = "back" if ahead(part[-2:]) > 0 else "forward"
    if part.startswith("shin"):
        rig["foot"] = three(foot(part[-2:]))
        rig["foot_radius"] = f"{FOOT_R:.3f}"
    return rig


def walker_specs() -> List[Spec]:
    load: Rig = {"carries": CARRIES, "release": "slide"}
    found = [Spec(WALKER, "robot", "city", measured(walker_whole), walker_whole, family=FAMILY, variant="whole",
                  dirt=0., far_budget=900, source=load)]
    for part in WALKER_PARTS:
        made = walker_part(part)
        found.append(Spec(f"{WALKER}_{part}", "dressing", "city", measured(made), made, family=FAMILY,
                          variant="part", dirt=0., solid=False, source=walker_rig(part)))
    return found


SPECS = tuple(walker_specs())
