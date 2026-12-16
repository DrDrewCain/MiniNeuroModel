from __future__ import annotations

import math
from typing import Callable, Dict, Optional, Sequence, Tuple, Union

import bmesh
from mathutils import Matrix
from mathutils import Vector as Vector3

from minimac_kit import Model, Spec, shade

Flat = Tuple[float, float]
Source = Dict[str, Union[str, Tuple[str, ...]]]
Look = Tuple[str, str]
Cell = Callable[[int, int], Optional[Look]]


def signed_area(ring: Sequence[Flat]) -> float:
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, list(ring[1:]) + [ring[0]])) / 2


def ccw(ring: Sequence[Flat]) -> list[Flat]:
    points = list(ring)
    return points if signed_area(points) > 0 else points[::-1]


def hashed(*values: int) -> float:
    h = 2166136261
    for v in values:
        h = ((h ^ (v & 0xFFFFFFFF)) * 16777619) & 0xFFFFFFFF
    return (h >> 8) / float(1 << 24)


def wall(m: Model, a: Flat, b: Flat, levels: Sequence[float], cell: Cell, cols: int = 1) -> None:
    piece = bmesh.new()
    grid = [[piece.verts.new((a[0] + (b[0] - a[0]) * i / cols, a[1] + (b[1] - a[1]) * i / cols, z)) for z in levels]
            for i in range(cols + 1)]
    alt: dict[bmesh.types.BMFace, Look] = {}
    for i in range(cols):
        for k in range(len(levels) - 1):
            look = cell(i, k)
            if look is None or levels[k + 1] - levels[k] <= 1e-6:
                continue
            face = piece.faces.new((grid[i][k], grid[i + 1][k], grid[i + 1][k + 1], grid[i][k + 1]))
            alt[face] = look
    loose = [v for v in piece.verts if not v.link_faces]
    if loose:
        bmesh.ops.delete(piece, geom=loose, context="VERTS")
    if not alt:
        piece.free()
        return
    first = next(iter(alt.values()))
    m.merge(piece, first[0], first[1], alt=alt, recalc=False)


def cap(m: Model, ring: Sequence[Flat], z: float, look: Look, down: bool = False) -> None:
    points = ccw(ring)
    if down:
        points = points[::-1]
    piece = bmesh.new()
    piece.faces.new([piece.verts.new((x, y, z)) for x, y in points])
    m.merge(piece, look[0], look[1], recalc=False)


def banded(m: Model, ring: Sequence[Flat], levels: Sequence[float], looks: Sequence[Look],
           top: Optional[Look] = None, cols: Optional[Callable[[float], int]] = None,
           cell: Optional[Callable[[int, int, int], Optional[Look]]] = None) -> None:
    points = ccw(ring)
    for e, a in enumerate(points):
        b = points[(e + 1) % len(points)]
        span = math.hypot(b[0] - a[0], b[1] - a[1])
        count = cols(span) if cols is not None else 1
        if cell is not None:
            pick = cell
            wall(m, a, b, levels, lambda i, k: pick(e, i, k), count)
        else:
            wall(m, a, b, levels, lambda i, k: looks[k], count)
    if top is not None:
        cap(m, points, levels[-1], top)


def ring_points(radius: float, segments: int, phase: float = 0., cx: float = 0., cy: float = 0.) -> list[Flat]:
    return [(cx + radius * math.cos(phase + math.tau * k / segments), cy + radius * math.sin(phase + math.tau * k / segments))
            for k in range(segments)]


def rect(x0: float, y0: float, x1: float, y1: float) -> list[Flat]:
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


def upright(m: Model, lo: Tuple[float, float, float], hi: Tuple[float, float, float], color: str, part: str) -> None:
    piece = bmesh.new()
    x0, y0, z0 = lo
    x1, y1, z1 = hi
    v = [piece.verts.new(p) for p in ((x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0),
                                     (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1))]
    for quad in ((0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7), (4, 5, 6, 7)):
        piece.faces.new([v[i] for i in quad])
    m.merge(piece, color, part, recalc=False)


def solid_box(m: Model, lo: Tuple[float, float, float], hi: Tuple[float, float, float], color: str, part: str) -> None:
    m.box(lo, hi, color, part)
    m.solid(lo, hi)


def fin(m: Model, at: Flat, normal: Flat, half_width: float, depth: float, z0: float, z1: float, color: str,
        part: str, back: float = 0.) -> None:
    nx, ny = normal
    tx, ty = -ny, nx
    xs = [at[0] + tx * s * half_width + nx * o for s in (-1, 1) for o in (-back, depth)]
    ys = [at[1] + ty * s * half_width + ny * o for s in (-1, 1) for o in (-back, depth)]
    upright(m, (min(xs), min(ys), z0), (max(xs), max(ys), z1), color, part)


def parapet(m: Model, x0: float, y0: float, x1: float, y1: float, z: float, thick: float, rise: float, color: str,
            part: str) -> None:
    upright(m, (x0, y0, z), (x1, y0 + thick, z + rise), color, part)
    upright(m, (x0, y1 - thick, z), (x1, y1, z + rise), color, part)
    upright(m, (x0, y0 + thick, z), (x0 + thick, y1 - thick, z + rise), color, part)
    upright(m, (x1 - thick, y0 + thick, z), (x1, y1 - thick, z + rise), color, part)


def interp(table: Sequence[Tuple[float, float]], x: float) -> float:
    for (x0, y0), (x1, y1) in zip(table, table[1:]):
        if x <= x1:
            return y0 + (y1 - y0) * (x - x0) / (x1 - x0)
    return table[-1][1]


def mast(m: Model, x: float, y: float, z0: float, stages: Sequence[Tuple[float, float, float]], color: str,
         light: str = "#ff5a3c") -> None:
    z = z0
    seg = m.seg(20, 10)
    for k, (length, r0, r1) in enumerate(stages):
        m.cylinder((x, y, z + length / 2), "Z", r0, length, color, "paint", seg, top=r1)
        if not m.far and k < len(stages) - 1:
            m.cylinder((x, y, z + length - .4), "Z", r1 * 1.55, .8, shade(color, .82), "metal", seg)
            if m.hero:
                for j in range(3):
                    a = math.tau * j / 3 + .4
                    m.box((x + math.cos(a) * r1 * 1.2 - .2, y + math.sin(a) * r1 * 1.2 - .2, z + length - 2.6),
                          (x + math.cos(a) * r1 * 1.2 + .2, y + math.sin(a) * r1 * 1.2 + .2, z + length - .8),
                          "#9aa3a8", "metal")
                for r in range(int(length / 3.)):
                    zz = z + 1.5 + r * 3.
                    m.cylinder((x, y, zz), "Z", (r0 + (r1 - r0) * (zz - z) / length) * 1.04, .22,
                               shade(color, .88), "paint", seg)
        if m.hero:
            ladder_r = max(r0, r1) * 1.05
            m.box((x + ladder_r, y - .25, z), (x + ladder_r + .08, y - .19, z + length), "#8c959b", "metal")
            m.box((x + ladder_r, y + .19, z), (x + ladder_r + .08, y + .25, z + length), "#8c959b", "metal")
        z += length
    m.sphere((x, y, z + .25), .45 if not m.far else .9, light, "glow", m.seg(12, 8))


WILLIS_T = 23.2
WILLIS_TOPS = {(-1, 1): 200., (1, -1): 200., (1, 1): 260., (-1, -1): 260., (0, 1): 355., (1, 0): 355., (0, -1): 355.,
               (-1, 0): 442., (0, 0): 442.}
WILLIS_FLOORS = ((0., 0.), (2., 9.), (50., 200.), (66., 260.), (90., 355.), (108., 442.))
WILLIS_PLANT = ((29, 32), (64, 66), (88, 90), (104, 108))
WILLIS_FIN = .45
WILLIS_GLASS = ("#363a3f", "#33373c", "#3a3e43", "#30343a")
WILLIS_SPANDREL, WILLIS_FIN_COLOR, WILLIS_LOUVRE = "#1b1d20", "#25282c", "#121416"
WILLIS_SLAT, WILLIS_ROOF_WHITE, WILLIS_ROOF_GREY = "#2c2f33", "#d7dad9", "#8b8a85"
WILLIS_ANTENNA = ((22., 2.3, 1.95), (24., 1.5, 1.2), (22., .95, .7), (12.5, .38, .14))
WILLIS_ANTENNAS = ((-24.6, 0.), (2.0, 0.))


def willis_bands(base: float, top: float, hero: bool) -> list[Tuple[float, float, str]]:
    bands: list[Tuple[float, float, str]] = []
    for f in range(108):
        z0, z1 = interp(WILLIS_FLOORS, f), interp(WILLIS_FLOORS, f + 1)
        lo, hi = max(z0, base), min(z1, top)
        if hi - lo <= 1e-6:
            continue
        if any(a <= f < b for a, b in WILLIS_PLANT):
            if hero:
                for s in range(int((hi - lo) / .6)):
                    bands.append((lo + s * .6, lo + s * .6 + .32, "louvre"))
                    bands.append((lo + s * .6 + .32, min(hi, lo + (s + 1) * .6), "slat"))
            elif bands and bands[-1][2] == "louvre":
                bands[-1] = (bands[-1][0], hi, "louvre")
            else:
                bands.append((lo, hi, "louvre"))
            continue
        cut = min(hi, z0 + 1.25)
        if cut > lo:
            bands.append((lo, cut, "spandrel"))
        bands.append((max(lo, cut), hi, f"glass{f}"))
    return bands


def willis_face_look(kind: str, face: int, col: int, hero: bool) -> Look:
    if kind == "spandrel":
        return WILLIS_SPANDREL, "paint"
    if kind == "louvre":
        return WILLIS_LOUVRE, "paint"
    if kind == "slat":
        return WILLIS_SLAT, "paint"
    floor = int(kind[5:])
    pick = hashed(face, floor, col if hero else 0)
    if hero and pick > .95:
        return "#4f555c", "glass"
    return WILLIS_GLASS[int(pick * 4) % 4], "glass"


def willis(m: Model, w: float, d: float, h: float) -> None:
    t = WILLIS_T
    lobby = interp(WILLIS_FLOORS, 2.)
    half = 1.5 * t
    face_id = 0
    for (i, j), top in sorted(WILLIS_TOPS.items()):
        cx, cy = i * t, j * t
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            low = WILLIS_TOPS.get((i + dx, j + dy), 0.)
            if low >= top:
                continue
            face_id += 1
            base = low if low > 0 or m.far else lobby
            nx, ny, tx, ty = float(dx), float(dy), float(-dy), float(dx)
            a = (cx + nx * t / 2 - tx * t / 2, cy + ny * t / 2 - ty * t / 2)
            b = (cx + nx * t / 2 + tx * t / 2, cy + ny * t / 2 + ty * t / 2)
            if m.far:
                levels = [base]
                kinds = []
                for p0, p1 in WILLIS_PLANT:
                    z0, z1 = interp(WILLIS_FLOORS, p0), interp(WILLIS_FLOORS, p1)
                    if z1 <= base or z0 >= top:
                        continue
                    if z0 > levels[-1]:
                        levels.append(z0)
                        kinds.append(("#2d3034", "glass"))
                    levels.append(min(z1, top))
                    kinds.append((WILLIS_LOUVRE, "paint"))
                if levels[-1] < top:
                    levels.append(top)
                    kinds.append(("#2d3034", "glass"))
                wall(m, a, b, levels, lambda c, k: kinds[k])
                continue
            bands = willis_bands(base, top, m.hero)
            levels = [bands[0][0]] + [hi for _, hi, _ in bands]
            cols = 15 if m.hero else 1
            wall(m, a, b, levels, lambda c, k: willis_face_look(bands[k][2], face_id, c, m.hero),
                 cols)
            for k in range(1, 5):
                u = -t / 2 + t * k / 5
                fin(m, (cx + nx * t / 2 + tx * u, cy + ny * t / 2 + ty * u), (nx, ny), .35, WILLIS_FIN, base, top,
                    WILLIS_FIN_COLOR, "paint")
            if m.hero:
                for k in range(1, 15):
                    if k % 3:
                        u = -t / 2 + t * k / 15
                        fin(m, (cx + nx * t / 2 + tx * u, cy + ny * t / 2 + ty * u), (nx, ny), .07, .24, base, top,
                            "#2a2d31", "metal")
        roof = WILLIS_ROOF_WHITE if top < 300 else WILLIS_ROOF_GREY
        cap(m, rect(cx - t / 2, cy - t / 2, cx + t / 2, cy + t / 2), top, (roof, "concrete"))
        if not m.far:
            for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                if WILLIS_TOPS.get((i + dx, j + dy), 0.) != top:
                    edge = (cx + dx * (t / 2 - .25), cy + dy * (t / 2 - .25))
                    reach = t / 2
                    upright(m, (edge[0] - (.25 if dx else reach), edge[1] - (.25 if dy else reach), top),
                            (edge[0] + (.25 if dx else reach), edge[1] + (.25 if dy else reach), top + 1.1),
                            "#30343a", "paint")
        m.solid((cx - t / 2 - WILLIS_FIN, cy - t / 2 - WILLIS_FIN, 0.),
                (cx + t / 2 + WILLIS_FIN, cy + t / 2 + WILLIS_FIN, top + 1.1))
        if top < 300:
            seg = m.seg(32, 14)
            m.cylinder((cx, cy, top + 2.2), "Z", 4.3, 4.4, "#e6e8e8", "metal", seg)
            m.cylinder((cx, cy, top + 4.75), "Z", 4.3, .7, "#cfd3d4", "metal", seg, top=3.2)
            m.solid((cx - 4.3, cy - 4.3, top), (cx + 4.3, cy + 4.3, top + 5.1))
            if m.hero:
                for k in range(12):
                    angle = math.tau * k / 12
                    m.box((cx + math.cos(angle) * 4.32 - .12, cy + math.sin(angle) * 4.32 - .12, top),
                          (cx + math.cos(angle) * 4.32 + .12, cy + math.sin(angle) * 4.32 + .12, top + 4.4), "#b9bfc1",
                          "metal")
        elif top < 400 and not m.far:
            for k, (ox, oy) in enumerate(((-5., -4.), (5.5, 3.5))):
                upright(m, (cx + ox - 3., cy + oy - 2., top), (cx + ox + 3., cy + oy + 2., top + 3.2), "#6d6f6e", "metal")
            m.solid((cx - 8.5, cy - 6., top), (cx + 8.5, cy + 5.5, top + 3.2))
    if not m.far:
        willis_lobby(m, half, lobby)
        for k, y in enumerate((-7.2, -2.4, 2.4, 7.2)):
            x0 = -half - 1.3
            m.box((x0, y - 1.55, 410.6), (x0 + 1.3, y + 1.55, 413.8), "#bcd7e3", "clear")
            m.box((x0 - .06, y - 1.6, 410.5), (x0 + 1.3, y + 1.6, 410.65), "#2a2d31", "metal")
        m.solid((-half - 1.36, -8.8, 410.5), (-half, 8.8, 413.8))
        for x, y in WILLIS_ANTENNAS:
            m.box((x - 4.5, y - 4.5, 442.), (x + 4.5, y + 4.5, 446.), "#5f6264", "metal")
            m.solid((x - 4.5, y - 4.5, 442.), (x + 4.5, y + 4.5, 446.))
    for x, y in WILLIS_ANTENNAS:
        start = 442. if m.far else 446.
        mast(m, x, y, start, ((WILLIS_ANTENNA[0][0] + 446. - start,) + WILLIS_ANTENNA[0][1:],) + WILLIS_ANTENNA[1:],
             "#e3e5e4")
        m.solid((x - 2.4, y - 2.4, 442.), (x + 2.4, y + 2.4, 527.2))


def willis_lobby(m: Model, half: float, lobby: float) -> None:
    inset = 2.2
    inner = half - inset
    glass_levels = [0., 3.2, 3.5, lobby - .9, lobby]
    looks = [("#4b5560", "glass"), ("#1b1d20", "paint"), ("#56616c", "glass"), ("#1b1d20", "paint")]
    banded(m, rect(-inner, -inner, inner, inner), glass_levels, looks,
           cols=lambda span: max(1, round(span / (3.1 if m.hero else 9.3))))
    for k in range(4):
        corners = [(-half, -half), (half, -half), (half, half), (-half, half)]
        inn = [(-inner, -inner), (inner, -inner), (inner, inner), (-inner, inner)]
        a, b = corners[k], corners[(k + 1) % 4]
        c, d = inn[(k + 1) % 4], inn[k]
        piece = bmesh.new()
        piece.faces.new([piece.verts.new((p[0], p[1], lobby)) for p in (a, d, c, b)])
        m.merge(piece, "#2a2c2f", "paint", recalc=False)
    pitch = WILLIS_T / 5
    count = 15
    for side in range(4):
        for k in range(count):
            u = -half + k * pitch
            x, y = {0: (u, -half), 1: (half, u), 2: (-u, half), 3: (-half, -u)}[side]
            upright(m, (x - .5, y - .5, 0.), (x + .5, y + .5, lobby), "#202326", "paint")
            if m.hero:
                m.box((x - .62, y - .62, 0.), (x + .62, y + .62, .5), "#3a3d40", "masonry")
    if m.hero:
        for side in range(4):
            u = 0.
            x, y = {0: (u, -inner), 1: (inner, u), 2: (-u, inner), 3: (-inner, -u)}[side]
            nx, ny = {0: (0., -1.), 1: (1., 0.), 2: (0., 1.), 3: (-1., 0.)}[side]
            tx, ty = -ny, nx
            for k in range(-3, 4):
                px, py = x + tx * k * 1.8, y + ty * k * 1.8
                m.box((min(px - tx * .8, px + tx * .8) - abs(nx) * .05, min(py - ty * .8, py + ty * .8) - abs(ny) * .05, 0.),
                      (max(px - tx * .8, px + tx * .8) + abs(nx) * .05, max(py - ty * .8, py + ty * .8) + abs(ny) * .05, 2.6),
                      "#7f8c96", "glass")


def fit_solids(m: Model) -> None:
    if not m.bm.verts:
        return
    xs = [v.co.x for v in m.bm.verts]
    ys = [v.co.y for v in m.bm.verts]
    zs = [v.co.z for v in m.bm.verts]
    lo = (min(xs), min(ys), min(zs))
    hi = (max(xs), max(ys), max(zs))
    fitted = []
    for a, b in m.solids:
        a2 = (max(a[0], lo[0]), max(a[1], lo[1]), max(a[2], lo[2]))
        b2 = (min(b[0], hi[0]), min(b[1], hi[1]), min(b[2], hi[2]))
        if b2[0] > a2[0] and b2[1] > a2[1] and b2[2] > a2[2]:
            fitted.append((a2, b2))
    m.solids = fitted


def fitted_to_mesh(build: Callable[..., None]) -> Callable[..., None]:
    def run(m: Model, w: float, d: float, h: float, **options: str | int | float | bool) -> None:
        build(m, w, d, h, **options)
        fit_solids(m)

    return run


def landmark(name: str, size: Tuple[float, float, float], build: Callable[..., None], variant: str,
             category: str = "structure", source: Optional[Source] = None, **options: str | int | float | bool) -> Spec:
    return Spec(name, category, "chicago", size, fitted_to_mesh(build), family="chicago", variant=variant, dirt=0.,
                options=tuple(options.items()), far_budget=900, source=source)


BEAN_A, BEAN_B, BEAN_MID, BEAN_UP, BEAN_DOWN = 6.4, 10.05, 4.6, 5.5, 5.9
PLAZA_W, PLAZA_D, PLAZA_T = 41., 81., .15
SUN = (-.42, .5, .76)


def smoothstep(e0: float, e1: float, x: float) -> float:
    t = min(1., max(0., (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)


def bean_floor(x: float, y: float) -> float:
    arch = 3.7 * (1 - smoothstep(2.6, 6.2, abs(y)))
    q = 1 - (x / 4.6) ** 2 - (y / 5.4) ** 2
    return arch + (2.3 * math.pow(q, 1.6) if q > 0 else 0.)


def blend(a: Sequence[float], b: Sequence[float], t: float) -> Tuple[float, float, float]:
    return a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t


def mirror_tone(nx: float, ny: float, nz: float, fine: bool) -> Tuple[float, float, float]:
    elevation = math.asin(max(-1., min(1., nz)))
    az = math.atan2(ny, nx)
    skyline = .16 + (.05 * math.sin(2 * az + .7) + .025 * math.sin(7 * az + 2.) if fine else 0.)
    edge = .07 if fine else .15
    sky_tone = blend((216., 227., 236.), (160., 189., 218.), smoothstep(skyline, 1.25, elevation))
    city = blend((62., 72., 86.), (104., 114., 126.), .5 + .5 * math.sin(3 * az + 1.3))
    above = blend(city, sky_tone, smoothstep(skyline - edge, skyline + edge, elevation))
    ground = blend((92., 96., 99.), (172., 173., 170.), smoothstep(-1.15, -.2, elevation))
    tone = blend(ground, above, smoothstep(-edge, edge / 2, elevation))
    glint = smoothstep(.9, .99, nx * SUN[0] + ny * SUN[1] + nz * SUN[2])
    return blend(tone, (250., 251., 252.), .85 * glint)


def quantised(rgb: Sequence[float], step: int = 12) -> str:
    return "#" + "".join(f"{max(0, min(255, int(round(c / step) * step))):02x}" for c in rgb)


def bean_plan(phi: float) -> float:
    n = 2.3
    return 1 / math.pow(math.pow(abs(math.cos(phi) / BEAN_A), n) + math.pow(abs(math.sin(phi) / BEAN_B), n), 1 / n)


def bean_shell(psi: float, phi: float, plan: float) -> Tuple[float, float, float]:
    c = math.cos(psi)
    m, reach = (2.6, BEAN_UP) if c > 0 else (2.8, BEAN_DOWN)
    rho = plan * math.pow(abs(math.sin(psi)), 2 / m)
    z = BEAN_MID + math.copysign(reach * math.pow(abs(c), 2 / m), c)
    return rho * math.cos(phi), rho * math.sin(phi), z


def bean_rim(phi: float, plan: float) -> float:
    def above(psi: float) -> bool:
        x, y, z = bean_shell(psi, phi, plan)
        return z > bean_floor(x, y)

    steps = 300
    lo = math.pi / 2
    hi = math.pi
    for j in range(1, steps + 1):
        psi = math.pi / 2 + math.pi / 2 * j / steps
        if not above(psi):
            hi = psi
            break
        lo = psi
    for _ in range(40):
        mid = (lo + hi) / 2
        if above(mid):
            lo = mid
        else:
            hi = mid
    return lo


def bean_crown(rings: int) -> list[float]:
    fine = 720
    psis = [math.pi / 2 * j / fine for j in range(fine + 1)]
    length = [0.]
    for j in range(1, fine + 1):
        step = 0.
        for phi in (0., math.pi / 4, math.pi / 2):
            plan = bean_plan(phi)
            step += math.dist(bean_shell(psis[j - 1], phi, plan), bean_shell(psis[j], phi, plan))
        length.append(length[-1] + step)
    out: list[float] = []
    j = 0
    for k in range(1, rings + 1):
        goal = length[-1] * k / rings
        while j < fine - 1 and length[j + 1] < goal:
            j += 1
        t = (goal - length[j]) / (length[j + 1] - length[j])
        out.append(psis[j] + (psis[j + 1] - psis[j]) * min(1., t))
    return out


def spaced(points: Sequence[Point3], count: int) -> list[Point3]:
    length = [0.]
    for a, b in zip(points, points[1:]):
        length.append(length[-1] + math.dist(a, b))
    out: list[Point3] = []
    j = 0
    for k in range(1, count + 1):
        goal = length[-1] * k / count
        while j < len(points) - 2 and length[j + 1] < goal:
            j += 1
        span = length[j + 1] - length[j]
        t = (goal - length[j]) / span if span > 0 else 0.
        out.append(lerp3(points[j], points[j + 1], min(1., t)))
    return out


def bean_profile(phi: float, crown: Sequence[float], lower_rings: int, under_rings: int,
                 lift: float) -> list[Point3]:
    plan = bean_plan(phi)
    rim = bean_rim(phi, plan)
    fine = 160
    upper = [bean_shell(psi, phi, plan) for psi in crown]
    lower = [bean_shell(math.pi / 2 + (rim - math.pi / 2) * j / fine, phi, plan) for j in range(fine + 1)]
    rx, ry, rz = lower[-1]
    under = [(rx * (1 - j / fine), ry * (1 - j / fine), bean_floor(rx * (1 - j / fine), ry * (1 - j / fine)))
             for j in range(fine + 1)]
    rings = upper + spaced(lower, lower_rings) + spaced(under, under_rings + 1)[:-1]
    return [(x, y, z + lift) for x, y, z in rings]


def bean_columns(segments: int) -> list[float]:
    samples = 2880
    phis = [math.tau * j / samples for j in range(samples + 1)]
    plan = [(bean_plan(phi) * math.cos(phi), bean_plan(phi) * math.sin(phi)) for phi in phis]
    heading = [math.atan2(plan[(j + 1) % samples][1] - plan[j - 1][1], plan[(j + 1) % samples][0] - plan[j - 1][0])
               for j in range(samples)]
    heading.append(heading[0] + math.tau)
    steps = [math.dist(plan[j], plan[j + 1]) for j in range(samples)]
    perimeter = sum(steps)
    weight = [0.]
    for j in range(samples):
        turn = abs((heading[j + 1] - heading[j] + math.pi) % math.tau - math.pi)
        weight.append(weight[-1] + .5 * steps[j] / perimeter + .5 * turn / math.tau)
    out: list[float] = []
    j = 0
    for k in range(segments):
        goal = weight[-1] * k / segments
        while weight[j + 1] < goal:
            j += 1
        t = (goal - weight[j]) / (weight[j + 1] - weight[j]) if weight[j + 1] > weight[j] else 0.
        out.append(phis[j] + (phis[j + 1] - phis[j]) * t)
    return out


def bean_surface(m: Model, upper_rings: int, lower_rings: int, under_rings: int, segments: int, lift: float) -> None:
    piece = bmesh.new()
    phis = bean_columns(segments)
    top = piece.verts.new((0., 0., BEAN_MID + BEAN_UP + lift))
    bottom = piece.verts.new((0., 0., bean_floor(0., 0.) + lift))
    crown = bean_crown(upper_rings)
    columns = [bean_profile(phi, crown, lower_rings, under_rings, lift) for phi in phis]
    rings = len(columns[0])
    grid = [[piece.verts.new(columns[s][k]) for s in range(segments)] for k in range(rings)]
    faces = []
    for s in range(segments):
        t = (s + 1) % segments
        faces.append(piece.faces.new((top, grid[0][s], grid[0][t])))
        faces.append(piece.faces.new((bottom, grid[-1][t], grid[-1][s])))
        for k in range(rings - 1):
            faces.append(piece.faces.new((grid[k][s], grid[k + 1][s], grid[k + 1][t], grid[k][t])))
    alt: dict[bmesh.types.BMFace, Look] = {}
    for face in faces:
        face.normal_update()
        n = face.normal
        alt[face] = (quantised(mirror_tone(n.x, n.y, n.z, m.hero), 3), "glass")
    m.merge(piece, "#c8d4e0", "glass", alt=alt, recalc=False)


def plaza(m: Model, w: float, d: float, t: float, cells: Tuple[int, int], tones: Sequence[str]) -> None:
    piece = bmesh.new()
    nx, ny = cells
    grid = [[piece.verts.new((-w / 2 + w * i / nx, -d / 2 + d * j / ny, t)) for j in range(ny + 1)] for i in range(nx + 1)]
    alt: dict[bmesh.types.BMFace, Look] = {}
    for i in range(nx):
        for j in range(ny):
            face = piece.faces.new((grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]))
            alt[face] = (tones[(i + 2 * j + int(hashed(i, j) * 1.6)) % len(tones)], "masonry")
    m.merge(piece, tones[0], "masonry", alt=alt, recalc=False)
    for x0, y0, x1, y1 in ((-w / 2, -d / 2, w / 2, -d / 2), (w / 2, -d / 2, w / 2, d / 2), (w / 2, d / 2, -w / 2, d / 2),
                           (-w / 2, d / 2, -w / 2, -d / 2)):
        wall(m, (x0, y0), (x1, y1), (0., t), lambda i, k: ("#8f8b86", "masonry"))


def cloud_gate(m: Model, w: float, d: float, h: float) -> None:
    tones = ("#a6a8a7", "#a3a5a4", "#a9aba9", "#a1a3a2")
    if m.far:
        plaza(m, PLAZA_W, PLAZA_D, PLAZA_T, (2, 4), tones[:2])
        bean_surface(m, 6, 4, 3, 22, PLAZA_T)
    else:
        plaza(m, PLAZA_W, PLAZA_D, PLAZA_T, (34, 68) if m.hero else (4, 8), tones)
        upper, lower, under, segments = (86, 42, 32, 352) if m.hero else (26, 13, 5, 88)
        bean_surface(m, upper, lower, under, segments, PLAZA_T)
    m.solid((-w / 2, -d / 2, 0.), (w / 2, d / 2, PLAZA_T))
    top = PLAZA_T + BEAN_MID + BEAN_UP
    m.solid((-BEAN_A - .05, -BEAN_B - .05, PLAZA_T + 3.6), (BEAN_A + .05, BEAN_B + .05, top))
    for sy in (-1, 1):
        y0, y1 = sorted((sy * 2.5, sy * (BEAN_B + .05)))
        m.solid((-BEAN_A - .05, y0, PLAZA_T), (BEAN_A + .05, y1, PLAZA_T + 3.7))


Point3 = Tuple[float, float, float]
MC_TIP, MC_NOTCH, MC_GLASS, MC_CORE, MC_LOBES = 20.3, 16.9, 16.6, 5.2, 16
MC_PARK, MC_LEVELS, MC_LAUNDRY, MC_APTS, MC_FLOORS = 10., 19, 55., 59., 40
MC_EAVE, MC_ROOF, MC_TOP = 167.5, 169., 179.2
MC_PHASE = math.radians(12.5)
MC_CREAM, MC_SLAB, MC_GLASS_TONE, MC_DARK = "#e8e3d6", "#d9d3c5", "#34414b", "#2b3036"
MC_RING_IN, MC_RING_OUT, MC_RING_TOP, MC_PARAPET = 8.2, 11.4, 3.4, 1.1
MC_HOLLOW, MC_LOUVRE, MC_GRAVEL = "#1a1e22", "#3d4248", "#a49f95"
MC_CARS = ("#9b2a22", "#c9ccce", "#1f2c3a", "#5d6b75", "#e2e0d8", "#2e4a3a", "#8a7a5a", "#30353b")


def strip(m: Model, lower: Sequence[Point3], upper: Sequence[Point3], look: Callable[[int], Optional[Look]],
          closed: bool = True, inward: bool = False) -> None:
    piece = bmesh.new()
    lo = [piece.verts.new(p) for p in lower]
    hi = [piece.verts.new(p) for p in upper]
    alt: dict[bmesh.types.BMFace, Look] = {}
    count = len(lower) if closed else len(lower) - 1
    for i in range(count):
        j = (i + 1) % len(lower)
        pick = look(i)
        if pick is None:
            continue
        quad = (lo[i], lo[j], hi[j], hi[i])
        alt[piece.faces.new(quad[::-1] if inward else quad)] = pick
    loose = [v for v in piece.verts if not v.link_faces]
    if loose:
        bmesh.ops.delete(piece, geom=loose, context="VERTS")
    if not alt:
        piece.free()
        return
    first = next(iter(alt.values()))
    m.merge(piece, first[0], first[1], alt=alt, recalc=False)


def petals(notch: float, tip: float, lobes: int, per: int, phase: float) -> list[Flat]:
    points = []
    for lobe in range(lobes):
        for k in range(per):
            t = k / per
            a = phase + math.tau * (lobe + t) / lobes
            r = notch + (tip - notch) * math.sin(math.pi * t) ** .62
            points.append((r * math.cos(a), r * math.sin(a)))
    return points


def lifted(ring: Sequence[Flat], z: float) -> list[Point3]:
    return [(x, y, z) for x, y in ring]


def scaled(ring: Sequence[Flat], factor: float) -> list[Flat]:
    return [(x * factor, y * factor) for x, y in ring]


def circle_under(ring: Sequence[Flat], radius: float) -> list[Flat]:
    return [(radius * x / math.hypot(x, y), radius * y / math.hypot(x, y)) for x, y in ring]


def slab_ring(m: Model, outer: Sequence[Flat], inner: Sequence[Flat], z0: float, z1: float, edge: Look, top: Look,
              under: Optional[Look]) -> None:
    strip(m, lifted(outer, z0), lifted(outer, z1), lambda i: edge)
    strip(m, lifted(outer, z1), lifted(inner, z1), lambda i: top, inward=True)
    if under is not None:
        strip(m, lifted(outer, z0), lifted(inner, z0), lambda i: under)


def marina_floor(k: int) -> float:
    return MC_APTS + (MC_EAVE - MC_APTS) * k / MC_FLOORS


def marina_city(m: Model, w: float, d: float, h: float) -> None:
    per = 10 if m.hero else (2 if m.far else 3)
    outer = petals(MC_NOTCH, MC_TIP, MC_LOBES, per, MC_PHASE)
    glass = circle_under(outer, MC_GLASS) if m.hero else ring_points(MC_GLASS, 32, MC_PHASE)
    if m.far:
        strip(m, lifted(glass, MC_PARK), lifted(glass, MC_ROOF), lambda i: ("#6f767c", "glass"))
        cap(m, glass, MC_ROOF, (MC_SLAB, "concrete"))
        for k in range(0, MC_FLOORS + 1, 8):
            z = marina_floor(k)
            strip(m, lifted(outer, z - .5), lifted(outer, z + 1.6), lambda i: (MC_CREAM, "concrete"))
        for k in range(0, MC_LEVELS + 1, 6):
            z = MC_PARK + (MC_LAUNDRY - MC_PARK) * k / MC_LEVELS
            strip(m, lifted(outer, z - .4), lifted(outer, z + 1.), lambda i: (MC_SLAB, "concrete"))
        m.cylinder((0., 0., MC_PARK / 2), "Z", 11., MC_PARK, "#3c4852", "glass", 8)
        m.cylinder((0., 0., (MC_ROOF + MC_TOP) / 2), "Z", MC_CORE, MC_TOP - MC_ROOF, MC_SLAB, "concrete", 8)
        marina_solids(m, outer)
        return
    lobby = ring_points(11., 24 if m.hero else 12, 0.)
    strip(m, lifted(lobby, 0.), lifted(lobby, MC_PARK - .4), lambda i: ("#3e4b56", "glass"))
    for k in range(MC_LOBES):
        a = MC_PHASE + math.tau * k / MC_LOBES
        x, y = 15.2 * math.cos(a), 15.2 * math.sin(a)
        if m.hero:
            m.cylinder((x, y, MC_PARK / 2), "Z", .55, MC_PARK, MC_SLAB, "concrete", 16)
        else:
            upright(m, (x - .5, y - .5, 0.), (x + .5, y + .5, MC_PARK), MC_SLAB, "concrete")
    cap(m, petals(MC_NOTCH, MC_TIP, MC_LOBES, 3 if not m.hero else per, MC_PHASE), MC_PARK - .35,
        (MC_SLAB, "concrete"), down=True)
    strip(m, lifted(glass, MC_PARK), lifted(glass, MC_LAUNDRY + .3), lambda i: (MC_HOLLOW, "paint"))
    if not m.hero:
        strip(m, lifted(glass, MC_APTS - .45), lifted(glass, MC_ROOF), lambda i: (MC_GLASS_TONE, "glass"))
    marina_parking(m, outer)
    strip(m, lifted(outer, MC_APTS - .45), lifted(outer, MC_APTS + .55), lambda i: (MC_CREAM, "concrete"))
    inner_laundry = circle_under(glass, 14.8)
    strip(m, lifted(inner_laundry, MC_LAUNDRY + .3), lifted(inner_laundry, MC_APTS - .45), lambda i: ("#23282d", "paint"))
    for k in range(1, MC_FLOORS + 1):
        z = marina_floor(k)
        if m.hero:
            slab_ring(m, outer, glass, z - .3, z, (MC_CREAM, "concrete"), ("#c9c4b8", "concrete"), ("#bdb8ac", "concrete"))
            rail = scaled(outer, .996)
            strip(m, lifted(rail, z), lifted(rail, z + 1.0), lambda i: ("#cfd8dd", "clear"))
            strip(m, lifted(rail, z + .98), lifted(rail, z + 1.08), lambda i: ("#9aa1a6", "metal"))
            for lobe in range(MC_LOBES):
                a = MC_PHASE + math.tau * lobe / MC_LOBES
                ca, sa = math.cos(a), math.sin(a)
                m.block((MC_NOTCH - MC_GLASS + .3, .16, marina_floor(1) - marina_floor(0) - .3),
                        Matrix.Translation(((MC_NOTCH + MC_GLASS) / 2 * ca, (MC_NOTCH + MC_GLASS) / 2 * sa,
                                            z + (marina_floor(1) - marina_floor(0)) / 2 - .15)) @ Matrix.Rotation(a, 4, "Z"),
                        "#d4cec1", "concrete")
            low = marina_floor(k - 1)
            strip(m, lifted(glass, low), lifted(glass, z - .3),
                  lambda i: ("#4a5a66", "glass") if hashed(k, i) > .86 else (MC_GLASS_TONE, "glass"))
        else:
            strip(m, lifted(outer, z - .35), lifted(scaled(outer, .95), z + .7), lambda i: (MC_CREAM, "concrete"))
    marina_roof(m, glass)
    marina_solids(m, outer)


def marina_roof(m: Model, glass: Sequence[Flat]) -> None:
    edge = scaled(glass, 1.004)
    lip = scaled(glass, .975)
    parapet = MC_ROOF + MC_PARAPET
    strip(m, lifted(edge, MC_EAVE), lifted(edge, parapet), lambda i: (MC_CREAM, "concrete"))
    strip(m, lifted(edge, parapet), lifted(lip, parapet), lambda i: ("#d9d4c8", "concrete"), inward=True)
    if m.hero:
        strip(m, lifted(lip, MC_ROOF), lifted(lip, parapet), lambda i: ("#c9c4b8", "concrete"), inward=True)
    cap(m, glass, MC_ROOF, (MC_GRAVEL, "concrete"))
    segs = 72 if m.hero else 24
    ring_out = ring_points(MC_RING_OUT, segs)
    ring_in = ring_points(MC_RING_IN, segs)
    top = MC_ROOF + MC_RING_TOP
    louvre = (MC_ROOF + .9, MC_ROOF + 2.6)
    strip(m, lifted(ring_out, MC_ROOF), lifted(ring_out, louvre[0]), lambda i: (MC_CREAM, "concrete"))
    if m.hero:
        slats = 8
        for k in range(slats):
            z0 = louvre[0] + (louvre[1] - louvre[0]) * k / slats
            z1 = louvre[0] + (louvre[1] - louvre[0]) * (k + 1) / slats
            tone = MC_LOUVRE if k % 2 == 0 else shade(MC_LOUVRE, 1.35)
            strip(m, lifted(ring_out, z0), lifted(ring_out, z1),
                  lambda i: (MC_CREAM, "concrete") if i % 6 == 0 else (tone, "metal"))
    else:
        strip(m, lifted(ring_out, louvre[0]), lifted(ring_out, louvre[1]), lambda i: (MC_LOUVRE, "metal"))
    strip(m, lifted(ring_out, louvre[1]), lifted(ring_out, top), lambda i: (MC_CREAM, "concrete"))
    strip(m, lifted(ring_out, top), lifted(ring_in, top), lambda i: ("#bdb8ad", "concrete"), inward=True)
    strip(m, lifted(ring_in, MC_ROOF), lifted(ring_in, top), lambda i: (MC_CREAM, "concrete"), inward=True)
    core_segs = 64 if m.hero else 20
    core = ring_points(MC_CORE, core_segs)
    collar = ring_points(MC_CORE + .45, core_segs)
    bands = ((MC_ROOF, MC_TOP - 3.6, ("#d6d0c3", "concrete")), (MC_TOP - 3.6, MC_TOP - 1.7, (MC_LOUVRE, "metal")),
             (MC_TOP - 1.7, MC_TOP - .75, ("#d6d0c3", "concrete")))
    for z0, z1, look in bands:
        strip(m, lifted(core, z0), lifted(core, z1), lambda i: look)
    strip(m, lifted(collar, MC_TOP - .75), lifted(core, MC_TOP - .75), lambda i: ("#b9b4a8", "concrete"))
    strip(m, lifted(collar, MC_TOP - .75), lifted(collar, MC_TOP), lambda i: (MC_CREAM, "concrete"))
    cap(m, collar, MC_TOP, ("#9d9a92", "concrete"))
    if m.hero:
        for k in range(8):
            a = math.tau * (k + .5) / 8
            x, y = (MC_RING_IN + MC_RING_OUT) / 2 * math.cos(a), (MC_RING_IN + MC_RING_OUT) / 2 * math.sin(a)
            m.cylinder((x, y, top + 2.2), "Z", .09, 4.4, "#8e9396", "metal", 8)
            m.cylinder((x, y, top + .15), "Z", .35, .3, "#6f7477", "metal", 12)
        for k in range(16):
            a = math.tau * k / 16
            ca, sa = math.cos(a), math.sin(a)
            frame = Matrix.Translation(((MC_RING_OUT + 2.2) * ca, (MC_RING_OUT + 2.2) * sa, MC_ROOF + .9)) @ \
                Matrix.Rotation(a, 4, "Z")
            m.block((2.6, 1.8, 1.8), frame, "#8a8e90", "metal")


def marina_parking(m: Model, outer: Sequence[Flat]) -> None:
    seg = len(outer)
    rise = (MC_LAUNDRY - MC_PARK) / MC_LEVELS
    turns = MC_LEVELS
    steps = seg * turns

    def at(ring: Sequence[Flat], i: int, dz: float) -> Point3:
        x, y = ring[i % seg]
        return x, y, MC_PARK + rise * i / seg + dz

    edge_lo = [at(outer, i, -.22) for i in range(steps + 1)]
    edge_hi = [at(outer, i, .18) for i in range(steps + 1)]
    strip(m, edge_lo, edge_hi, lambda i: (MC_SLAB, "concrete"), closed=False)
    if m.hero:
        inner = circle_under(outer, MC_GLASS - .2)
        strip(m, edge_hi, [at(inner, i, .18) for i in range(steps + 1)], lambda i: ("#8d8b86", "concrete"),
              closed=False, inward=True)
        strip(m, edge_lo, [at(inner, i, -.22) for i in range(steps + 1)], lambda i: ("#a29f98", "concrete"),
              closed=False)
        for level in range(turns):
            for lobe in range(MC_LOBES):
                for side in (-.22, .22):
                    pick = hashed(level, lobe, int(side * 10))
                    if pick > .82:
                        continue
                    a = MC_PHASE + math.tau * (lobe + .5 + side) / MC_LOBES
                    r = 17.2
                    z = MC_PARK + rise * (level + (lobe + .5 + side) / MC_LOBES) + .18
                    car = MC_CARS[int(pick * 97) % len(MC_CARS)]
                    frame = Matrix.Translation((r * math.cos(a), r * math.sin(a), z + .38)) @ Matrix.Rotation(a, 4, "Z")
                    m.block((4.3, 1.75, .76), frame, car, "paint")
                    m.block((2.2, 1.55, .55), frame @ Matrix.Translation((-.2, 0., .62)), "#1f2830", "glass")
        return
    per_turn = 24
    car_steps = per_turn * turns

    def car_at(i: int, dz: float) -> Point3:
        a = MC_PHASE + math.tau * i / per_turn
        return 17.6 * math.cos(a), 17.6 * math.sin(a), MC_PARK + rise * i / per_turn + dz

    strip(m, [car_at(i, .18) for i in range(car_steps + 1)], [car_at(i, 1.55) for i in range(car_steps + 1)],
          lambda i: (MC_CARS[int(hashed(i, 3) * 97) % len(MC_CARS)], "paint") if hashed(i, 7) < .72 else ("#3b3e42", "paint"),
          closed=False)


def marina_solids(m: Model, outer: Sequence[Flat]) -> None:
    reach = max(max(abs(x), abs(y)) for x, y in outer)
    for hx, hy in ((reach, 11.), (11., reach), (17.6, 17.6)):
        m.solid((-hx, -hy, 0.), (hx, hy, MC_ROOF + MC_PARAPET))
    m.solid((-MC_RING_OUT, -MC_RING_OUT, MC_ROOF), (MC_RING_OUT, MC_RING_OUT, MC_ROOF + MC_RING_TOP))
    m.solid((-MC_CORE - .5, -MC_CORE - .5, MC_ROOF), (MC_CORE + .5, MC_CORE + .5, MC_TOP))


Vec = Tuple[float, float, float]


def add(a: Vec, b: Vec, k: float = 1.) -> Vec:
    return a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k


def sub(a: Vec, b: Vec) -> Vec:
    return a[0] - b[0], a[1] - b[1], a[2] - b[2]


def cross(a: Vec, b: Vec) -> Vec:
    return a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]


def unit(a: Vec) -> Vec:
    n = math.sqrt(a[0] ** 2 + a[1] ** 2 + a[2] ** 2)
    return a[0] / n, a[1] / n, a[2] / n


def lerp3(a: Vec, b: Vec, t: float) -> Vec:
    return a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t


def convex(m: Model, points: Sequence[Vec], faces: Sequence[Sequence[int]], color: str, part: str) -> None:
    centre = tuple(sum(p[i] for p in points) / len(points) for i in range(3))
    piece = bmesh.new()
    verts = [piece.verts.new(p) for p in points]
    for face in faces:
        a, b, c = points[face[0]], points[face[1]], points[face[2]]
        normal = cross(sub(b, a), sub(c, a))
        mid = tuple(sum(points[i][k] for i in face) / len(face) for k in range(3))
        outward = sum(normal[k] * (mid[k] - centre[k]) for k in range(3))
        ordered = list(face) if outward >= 0 else list(face)[::-1]
        piece.faces.new([verts[i] for i in ordered])
    m.merge(piece, color, part, recalc=False)


def bar(m: Model, p: Vec, q: Vec, out: Vec, width: float, depth: float, color: str, part: str,
        front_only: bool = False) -> None:
    side = unit(cross(sub(q, p), out))
    half = width / 2
    base = [add(p, side, -half), add(p, side, half), add(q, side, half), add(q, side, -half)]
    front = [add(v, out, depth) for v in base]
    if front_only:
        convex(m, base + front, ((4, 5, 6, 7),), color, part)
        return
    convex(m, base + front, ((4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)), color, part)


def taper_grid(m: Model, a0: Vec, b0: Vec, a1: Vec, b1: Vec, levels: Sequence[float], cols: int,
               look: Callable[[int, int], Optional[Look]]) -> None:
    z0, z1 = a0[2], a1[2]
    piece = bmesh.new()
    grid = []
    for z in levels:
        t = (z - z0) / (z1 - z0)
        left, right = lerp3(a0, a1, t), lerp3(b0, b1, t)
        grid.append([piece.verts.new(lerp3(left, right, j / cols)) for j in range(cols + 1)])
    alt: dict[bmesh.types.BMFace, Look] = {}
    for i in range(len(levels) - 1):
        if levels[i + 1] - levels[i] <= 1e-6:
            continue
        for j in range(cols):
            pick = look(i, j)
            if pick is None:
                continue
            alt[piece.faces.new((grid[i][j], grid[i][j + 1], grid[i + 1][j + 1], grid[i + 1][j]))] = pick
    loose = [v for v in piece.verts if not v.link_faces]
    if loose:
        bmesh.ops.delete(piece, geom=loose, context="VERTS")
    if not alt:
        piece.free()
        return
    first = next(iter(alt.values()))
    m.merge(piece, first[0], first[1], alt=alt, recalc=False)


HK_BASE, HK_TOP, HK_BODY, HK_ROOF, HK_MAST_TOP = (41.2, 26.3), (24.45, 15.4), 337., 343.7, 457.
HK_FLOORS = 100
HK_TIER = 18 * 337. / 100
HK_TIERS = tuple(HK_TIER * k for k in range(6))
HK_PENTHOUSE = ((-22.75, 6.7), (-19.35, 8.7), (14.55, 9.0), (14.85, -7.7), (-13.05, -8.0), (-13.05, -10.5),
                (-16.25, -10.5), (-22.75, -7.2))
HK_MASTS = ((-16.35, -.05), (14.75, .35))
HK_MAST = ((31., 1.6, 1.3), (34., 1.15, .9), (30., .8, .5), (14.6, .36, .12))
HK_FOOT = 1.3
HK_GLASS, HK_GLASS_ALT, HK_SPANDREL, HK_STEEL = "#3f3b38", "#46423f", "#222326", "#141517"
HK_LOUVRE, HK_STORE = "#2a2b2e", "#59605f"
HK_DEPTH = {"column": .7, "corner": 1.25, "diagonal": .95, "tie": 1.1, "mullion": .35}


def hk_half(z: float) -> Tuple[float, float]:
    t = z / HK_BODY
    return HK_BASE[0] + (HK_TOP[0] - HK_BASE[0]) * t, HK_BASE[1] + (HK_TOP[1] - HK_BASE[1]) * t


def hk_faces() -> list[Tuple[Vec, Vec, Vec, Vec, Vec, int]]:
    bx, by = HK_BASE
    tx, ty = HK_TOP
    h = HK_BODY
    corners0 = ((-bx, -by, 0.), (bx, -by, 0.), (bx, by, 0.), (-bx, by, 0.))
    corners1 = ((-tx, -ty, h), (tx, -ty, h), (tx, ty, h), (-tx, ty, h))
    faces = []
    for k in range(4):
        a0, b0 = corners0[k], corners0[(k + 1) % 4]
        a1, b1 = corners1[k], corners1[(k + 1) % 4]
        out = unit(cross(sub(b0, a0), sub(a1, a0)))
        faces.append((a0, b0, a1, b1, out, 2 if k % 2 == 0 else 1))
    return faces


def hk_point(a0: Vec, b0: Vec, a1: Vec, b1: Vec, u: float, z: float) -> Vec:
    t = z / HK_BODY
    return lerp3(lerp3(a0, a1, t), lerp3(b0, b1, t), u)


def hk_floor_look(floor: int) -> Optional[str]:
    if floor < 2:
        return HK_STORE
    if floor in (42, 43) or floor >= 96:
        return HK_LOUVRE
    return None


def hancock(m: Model, w: float, d: float, h: float) -> None:
    storey = HK_BODY / HK_FLOORS
    faces = hk_faces()
    for k, (a0, b0, a1, b1, out, xs) in enumerate(faces):
        if m.far:
            far_levels = [0., 2 * storey, 42 * storey, 44 * storey, 96 * storey, HK_BODY]
            far_looks = (HK_STORE, HK_GLASS, HK_LOUVRE, HK_GLASS, HK_LOUVRE)
            taper_grid(m, a0, b0, a1, b1, far_levels, 1, lambda i, j: (far_looks[i], "glass"))
        else:
            levels: list[float] = []
            looks: list[Look] = []
            for f in range(HK_FLOORS):
                z = f * storey
                special = hk_floor_look(f)
                if special is not None:
                    levels.append(z)
                    looks.append((special, "glass" if special == HK_STORE else "metal"))
                    continue
                levels += [z, z + .95]
                looks += [(HK_SPANDREL, "metal"), (HK_GLASS, "glass")]
            levels.append(HK_BODY)
            cols = (40 if xs == 2 else 24) if m.hero else 1

            def cell(i: int, j: int, k: int = k, looks: list[Look] = looks, cols: int = cols) -> Look:
                look = looks[i]
                if m.hero and look[0] == HK_GLASS and hashed(k, i, j // 2) > .9:
                    return HK_GLASS_ALT, "glass"
                return look

            taper_grid(m, a0, b0, a1, b1, levels, cols, cell)
        hk_frame(m, a0, b0, a1, b1, out, xs)
    corner_out = [unit(add(faces[k][4], faces[(k - 1) % 4][4])) for k in range(4)]
    for k in range(4):
        a0, a1 = faces[k][0], faces[k][2]
        bar(m, lerp3(a0, a1, HK_FOOT / HK_BODY), a1, corner_out[k], 2.2, HK_DEPTH["corner"], HK_STEEL, "metal",
            front_only=m.far)
    tx, ty = HK_TOP
    cap(m, rect(-tx, -ty, tx, ty), HK_BODY, ("#3b3c3e", "concrete"))
    if not m.far:
        parapet(m, -tx, -ty, tx, ty, HK_BODY, .6, 1.1, HK_STEEL, "metal")
    hk_roof(m)
    hk_solids(m)


def hk_frame(m: Model, a0: Vec, b0: Vec, a1: Vec, b1: Vec, out: Vec, wide: int) -> None:
    flat = m.far
    for z0, z1 in zip(HK_TIERS, HK_TIERS[1:]):
        z0 = max(z0, HK_FOOT)
        bar(m, hk_point(a0, b0, a1, b1, 0., z0), hk_point(a0, b0, a1, b1, 1., z1), out, 2.,
            HK_DEPTH["diagonal"], HK_STEEL, "metal", front_only=flat)
        bar(m, hk_point(a0, b0, a1, b1, 1., z0), hk_point(a0, b0, a1, b1, 0., z1), out, 2.,
            HK_DEPTH["diagonal"] + .04, HK_STEEL, "metal", front_only=flat)
    start = HK_TIERS[-1]
    reach = (HK_BODY - 1. - start) / HK_TIER
    bar(m, hk_point(a0, b0, a1, b1, 0., start), hk_point(a0, b0, a1, b1, reach, HK_BODY - 1.), out, 2.,
        HK_DEPTH["diagonal"], HK_STEEL, "metal", front_only=flat)
    bar(m, hk_point(a0, b0, a1, b1, 1., start), hk_point(a0, b0, a1, b1, 1. - reach, HK_BODY - 1.), out, 2.,
        HK_DEPTH["diagonal"] + .04, HK_STEEL, "metal", front_only=flat)
    for z in HK_TIERS[1:] + (HK_BODY,):
        zz = min(z, HK_BODY - 1.)
        bar(m, hk_point(a0, b0, a1, b1, 0., zz - .9), hk_point(a0, b0, a1, b1, 1., zz - .9), out, 2.2,
            HK_DEPTH["tie"], HK_STEEL, "metal", front_only=flat)
    if flat:
        return
    columns = 10 if wide == 2 else 6
    for c in range(1, columns):
        u = c / columns
        bar(m, hk_point(a0, b0, a1, b1, u, HK_FOOT), hk_point(a0, b0, a1, b1, u, HK_BODY), out, .9,
            HK_DEPTH["column"], HK_SPANDREL, "metal")
    for z0, z1 in zip(HK_TIERS, HK_TIERS[1:]):
        centre = hk_point(a0, b0, a1, b1, .5, (z0 + z1) / 2)
        bar(m, add(centre, (0., 0., -1.6)), add(centre, (0., 0., 1.6)), out, 3.2, HK_DEPTH["diagonal"] + .1,
            "#1b1c1f", "metal")
    if not m.hero:
        return
    bays = 20 if wide == 2 else 12
    for c in range(1, bays):
        u = c / bays
        bar(m, hk_point(a0, b0, a1, b1, u, 2 * HK_BODY / HK_FLOORS), hk_point(a0, b0, a1, b1, u, HK_BODY), out, .32,
            HK_DEPTH["mullion"], HK_SPANDREL, "metal")


def hk_roof(m: Model) -> None:
    ring = ccw(HK_PENTHOUSE)
    if m.far:
        m.prism(ring, HK_BODY, HK_ROOF, HK_SPANDREL, "metal")
    else:
        levels = [HK_BODY, HK_BODY + 1.2, HK_ROOF - .8, HK_ROOF]
        looks = ((HK_SPANDREL, "metal"), (HK_LOUVRE, "metal"), (HK_SPANDREL, "metal"))
        banded(m, ring, levels, looks, top=("#46474a", "concrete"),
               cols=(lambda span: max(1, int(span / 2.))) if m.hero else None,
               cell=(lambda e, i, k: (HK_SPANDREL, "metal") if k == 1 and i % 2 == 0 else looks[k]) if m.hero else None)
    for x, y in HK_MASTS:
        m.box((x - 2.6, y - 2.6, HK_ROOF), (x + 2.6, y + 2.6, HK_ROOF + 3.), "#2e3033", "metal")
        mast(m, x, y, HK_ROOF + (0. if m.far else 3.), HK_MAST if not m.far else
             tuple((length + (3. if i == 0 else 0.), r0, r1) for i, (length, r0, r1) in enumerate(HK_MAST)), "#3b3d40")
    if m.hero:
        for x, y in ((-6., 12.), (5., 12.), (-6., -12.), (5., -12.), (19., 5.), (19., -5.)):
            m.box((x - 1.8, y - 1.2, HK_BODY), (x + 1.8, y + 1.2, HK_BODY + 2.2), "#5d6064", "metal")
        m.box((-20., 11.5, HK_BODY), (-14., 13.2, HK_BODY + 3.4), "#4a4c50", "metal")


def hk_solids(m: Model) -> None:
    cuts = (0., 30., 60., 90., 120., 150., 180., 210., 240., 270., 300., HK_BODY)
    pad = 1.59
    for z0, z1 in zip(cuts, cuts[1:]):
        hx, hy = hk_half(z0)
        m.solid((-hx - pad, -hy - pad, z0), (hx + pad, hy + pad, z1))
    tx, ty = HK_TOP
    m.solid((-tx - .1, -ty - .1, HK_BODY), (tx + .1, ty + .1, HK_BODY + 1.1))
    m.solid((-22.8, -10.6, HK_BODY), (14.9, 9.1, HK_ROOF))
    for x, y in HK_MASTS:
        m.solid((x - 2.6, y - 2.6, HK_ROOF), (x + 2.6, y + 2.6, HK_MAST_TOP))


Linear = Tuple[float, float]
TZ = Tuple[float, float]


def clip(poly: list[TZ], a: float, b: float, c: float) -> list[TZ]:
    out: list[TZ] = []
    for i, cur in enumerate(poly):
        prev = poly[i - 1]
        fc, fp = a * cur[0] + b * cur[1] + c, a * prev[0] + b * prev[1] + c
        if fc >= 0:
            if fp < 0:
                k = fp / (fp - fc)
                out.append((prev[0] + (cur[0] - prev[0]) * k, prev[1] + (cur[1] - prev[1]) * k))
            out.append(cur)
        elif fp >= 0:
            k = fp / (fp - fc)
            out.append((prev[0] + (cur[0] - prev[0]) * k, prev[1] + (cur[1] - prev[1]) * k))
    return out


def poly_area(poly: Sequence[TZ]) -> float:
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(poly, list(poly[1:]) + [poly[0]]))) / 2


def panel_wall(m: Model, a: Flat, b: Flat, levels: Sequence[float], low: Linear, top: Linear,
               look: Callable[[int, int], Optional[Look]], cols: int = 1) -> None:
    length = math.hypot(b[0] - a[0], b[1] - a[1])
    if length < 1e-4:
        return
    piece = bmesh.new()
    alt: dict[bmesh.types.BMFace, Look] = {}
    for k in range(len(levels) - 1):
        z0, z1 = levels[k], levels[k + 1]
        if z1 - z0 <= 1e-6:
            continue
        for c in range(cols):
            pick = look(k, c)
            if pick is None:
                continue
            t0, t1 = c / cols, (c + 1) / cols
            poly: list[TZ] = [(t0, z0), (t1, z0), (t1, z1), (t0, z1)]
            poly = clip(poly, -(low[1] - low[0]), 1., -low[0])
            if len(poly) >= 3:
                poly = clip(poly, top[1] - top[0], -1., top[0])
            if len(poly) < 3 or poly_area(poly) * length < 1e-3:
                continue
            verts = [piece.verts.new((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, z)) for t, z in poly]
            alt[piece.faces.new(verts)] = pick
    if not alt:
        piece.free()
        return
    first = next(iter(alt.values()))
    m.merge(piece, first[0], first[1], alt=alt, recalc=False)


def cap3(m: Model, ring: Sequence[Flat], height: Callable[[float, float], float], look: Look) -> None:
    points = ccw(ring)
    piece = bmesh.new()
    piece.faces.new([piece.verts.new((x, y, height(x, y))) for x, y in points])
    bmesh.ops.triangulate(piece, faces=list(piece.faces))
    m.merge(piece, look[0], look[1], recalc=False)


def shifted(ring: Sequence[Flat], dx: float, dy: float) -> list[Flat]:
    return [(x + dx, y + dy) for x, y in ring]


def floor_levels(z0: float, z1: float, storey: float, split: float) -> list[float]:
    levels = []
    z = z0
    while z < z1 - 1e-6:
        levels.append(z)
        if split > 0 and z + split < z1:
            levels.append(z + split)
        z += storey
    levels.append(z1)
    return levels


AON_H, AON_TOP, AON_TOP_BOX = (29.55, 30.15), 340., (-15.65, -16.45, 15.85, 16.35, 346.)
AON_NOTCH, AON_CHAMFER, AON_FLOORS, AON_LOBBY = (5.5, 6.4), 2.3, 83, 8.2
AON_PIER, AON_GLASS, AON_SPANDREL, AON_RECESS = "#dcdcd6", "#454c53", "#9a9b97", "#3a3f44"
AON_SPACING = 3.05


def aon_outline() -> list[Flat]:
    hx, hy = AON_H
    nx, ny = AON_NOTCH
    c = AON_CHAMFER
    south_east = [(hx - nx - c, -hy), (hx - nx, -hy + c), (hx - nx, -hy + ny), (hx - c, -hy + ny), (hx, -hy + ny + c)]
    ring: list[Flat] = []
    for sx, sy in ((1, -1), (1, 1), (-1, 1), (-1, -1)):
        corner = [(x * sx, y * -sy) for x, y in south_east]
        ring += corner if sx * -sy > 0 else corner[::-1]
    return ccw(ring)


def aon(m: Model, w: float, d: float, h: float) -> None:
    ring = aon_outline()
    storey = (AON_TOP - AON_LOBBY) / (AON_FLOORS - 1)
    inset = .9
    if m.far:
        levels = [0., AON_LOBBY, AON_TOP]
        banded(m, ring, levels, ((AON_RECESS, "glass"), ("#b9bab6", "concrete")), top=("#a8a9a5", "concrete"))
    else:
        levels = [0., AON_LOBBY] + [AON_LOBBY + storey * f + o for f in range(AON_FLOORS - 1) for o in (0., 1.1)] + [AON_TOP]
        levels = sorted(set(round(z, 4) for z in levels))
        looks = [(AON_RECESS, "glass")] + [((AON_SPANDREL, "concrete") if i % 2 == 0 else (AON_GLASS, "glass"))
                                           for i in range(len(levels) - 2)]
        banded(m, ring, levels, looks, top=("#b3b4b0", "concrete"),
               cols=(lambda span: max(1, 2 * round(span / AON_SPACING))) if m.hero else None,
               cell=(lambda e, i, k: ("#4d555c", "glass") if k > 0 and looks[k][0] == AON_GLASS
                     and hashed(e, i // 2, k) > .9 else looks[k]) if m.hero else None)
    for e, a in enumerate(ring):
        b = ring[(e + 1) % len(ring)]
        span = math.hypot(b[0] - a[0], b[1] - a[1])
        if span < 2.:
            continue
        tx, ty = (b[0] - a[0]) / span, (b[1] - a[1]) / span
        nx, ny = ty, -tx
        count = max(1, round(span / AON_SPACING))
        for i in range(count + 1):
            if (i == 0 or i == count) and span < 30.:
                continue
            u = i / count
            px, py = a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u
            half = .62
            depth = 1.05 if not m.far else .9
            base_z = 0. if not m.far else 0.
            tip = (px + nx * depth, py + ny * depth)
            left = (px - tx * half, py - ty * half)
            right = (px + tx * half, py + ty * half)
            if m.far and i % 3 != 0:
                continue
            pts = [(left[0], left[1], base_z), (tip[0], tip[1], base_z), (right[0], right[1], base_z),
                   (left[0], left[1], AON_TOP + .9), (tip[0], tip[1], AON_TOP + .9), (right[0], right[1], AON_TOP + .9)]
            faces = ((0, 1, 4, 3), (1, 2, 5, 4)) if m.far else ((0, 1, 4, 3), (1, 2, 5, 4), (3, 4, 5))
            convex(m, pts + [(px - nx * inset, py - ny * inset, AON_TOP / 2)], faces, AON_PIER, "concrete")
    x0, y0, x1, y1, ztop = AON_TOP_BOX
    if m.far:
        m.box((x0, y0, AON_TOP), (x1, y1, ztop), "#c9cac6", "concrete")
    else:
        banded(m, rect(x0, y0, x1, y1), [AON_TOP, AON_TOP + 1.2, ztop - .6, ztop],
               ((AON_PIER, "concrete"), ("#7d8186", "metal"), (AON_PIER, "concrete")), top=("#9fa09c", "concrete"),
               cols=(lambda span: max(1, int(span / 1.5))) if m.hero else None,
               cell=(lambda e, i, k: (AON_PIER, "concrete") if k == 1 and i % 2 == 0 else
                     ((AON_PIER, "concrete") if k != 1 else ("#7d8186", "metal"))) if m.hero else None)
        if m.hero:
            for k in range(6):
                x = -10. + k * 4.
                m.box((x - 1.2, 18.5, AON_TOP), (x + 1.2, 21., AON_TOP + 2.4), "#8e9196", "metal")
                m.box((x - 1.2, -21., AON_TOP), (x + 1.2, -18.5, AON_TOP + 2.4), "#8e9196", "metal")
    hx, hy = AON_H
    m.solid((-hx - 1.05, -hy - 1.05, 0.), (hx + 1.05, hy + 1.05, AON_TOP + .9))
    m.solid((x0, y0, AON_TOP), (x1, y1, ztop))


PRU_H, PRU_EAVE, PRU_SPIRE_TOP, PRU_FLOORS = (20.85, 28.2), 236., 303., 64
PRU_STAGES = ((0., 236., 7.), (3.6, 246., 6.), (7.2, 255., 5.), (10.8, 263., 4.5), (14.4, 270., 6.))
PRU_GRANITE, PRU_GRANITE_DARK, PRU_GLASS, PRU_ROOF = "#b8aea6", "#a59b94", "#4e5a63", "#8d8884"
PRU_NOTCH = 2.4


def gable_height(x: float, y: float, hx: float, hy: float, eave: float, rise: float) -> float:
    return eave + rise * (1 - min(abs(x) / hx, abs(y) / hy))


def pru_ring(hx: float, hy: float, notch: float) -> list[Flat]:
    if notch <= 0:
        return rect(-hx, -hy, hx, hy)
    n = notch
    return [(-hx + n, -hy), (hx - n, -hy), (hx - n, -hy + n), (hx, -hy + n), (hx, hy - n), (hx - n, hy - n),
            (hx - n, hy), (-hx + n, hy), (-hx + n, hy - n), (-hx, hy - n), (-hx, -hy + n), (-hx + n, -hy + n)]


def two_prudential(m: Model, w: float, d: float, h: float) -> None:
    storey = PRU_EAVE / 58
    previous = 0.
    for index, (inset, eave, rise) in enumerate(PRU_STAGES):
        hx, hy = PRU_H[0] - inset, PRU_H[1] - inset
        ring = pru_ring(hx, hy, 0. if m.far else PRU_NOTCH * (1 if index == 0 else .6))
        base = previous if index else 0.

        def roof(x: float, y: float, hx: float = hx, hy: float = hy, eave: float = eave, rise: float = rise) -> float:
            return gable_height(x, y, hx, hy, eave, rise)

        if m.far:
            levels = [base, eave + rise]
        elif index == 0:
            levels = floor_levels(0., eave + rise, storey, 1.35)
            levels[1] = 5.5
        else:
            levels = floor_levels(base, eave + rise, storey, 1.35)
        for e, a in enumerate(ring):
            b = ring[(e + 1) % len(ring)]
            span = math.hypot(b[0] - a[0], b[1] - a[1])
            cols = max(1, round(span / 1.2)) if m.hero else 1
            if not m.far and not m.hero and index == 0 and span > 10.:
                tx, ty = (b[0] - a[0]) / span, (b[1] - a[1]) / span
                count = round(span / 3.2)
                for c in range(1, count):
                    u = c / count
                    fin(m, (a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u), (ty, -tx), .45, .35, 5.5,
                        eave + rise * (1 - abs(2 * u - 1)) - .3, PRU_GRANITE_DARK, "concrete")

            def look(k: int, c: int, e: int = e, index: int = index, cols: int = cols, span: float = span) -> Look:
                if m.far:
                    return PRU_GRANITE, "concrete"
                if index == 0 and k == 0:
                    return "#3d464d", "glass"
                band = (k - (1 if index == 0 else 0)) % 2
                if band == 0:
                    return PRU_GRANITE, "concrete"
                if span < 4.:
                    return PRU_GRANITE_DARK, "concrete"
                pier = cols > 2 and c % 2 == 0
                if pier:
                    return PRU_GRANITE_DARK, "concrete"
                return ("#56636c", "glass") if m.hero and hashed(e, k, c) > .9 else (PRU_GLASS, "glass")

            panel_wall(m, a, b, levels, (base, base), (roof(*a), roof(*b)), look, cols)
        piece = bmesh.new()
        apex = piece.verts.new((0., 0., eave + rise))
        for e, a in enumerate(ring):
            b = ring[(e + 1) % len(ring)]
            va = piece.verts.new((a[0], a[1], roof(*a)))
            vb = piece.verts.new((b[0], b[1], roof(*b)))
            piece.faces.new((va, vb, apex))
        m.merge(piece, PRU_ROOF, "concrete", recalc=False)
        previous = eave
    if not m.far:
        for index, (inset, eave, rise) in enumerate(PRU_STAGES):
            hx, hy = PRU_H[0] - inset, PRU_H[1] - inset
            for sx, sy, axis in ((1, 0, "x"), (-1, 0, "x"), (0, 1, "y"), (0, -1, "y")):
                half = hy if axis == "x" else hx
                px, py = sx * (hx + .05), sy * (hy + .05)
                for side in (-1, 1):
                    peak = (px, py, eave + rise)
                    if axis == "x":
                        foot = (px, py + side * half, eave)
                        out = (float(sx), 0., 0.)
                    else:
                        foot = (px + side * half, py, eave)
                        out = (0., float(sy), 0.)
                    bar(m, foot, peak, out, .9, .45, "#cfc7bf", "concrete")
    z = PRU_STAGES[-1][1] + PRU_STAGES[-1][2]
    m.cylinder((0., 0., z + 1.), "Z", 2.4, 2., "#6f6c69", "metal", m.seg(16, 8))
    m.cylinder((0., 0., (z + 2. + PRU_SPIRE_TOP) / 2 - .4), "Z", 1.25, PRU_SPIRE_TOP - z - 2.8, "#c9c6c2", "metal",
               m.seg(16, 8), top=.12)
    m.sphere((0., 0., PRU_SPIRE_TOP - .45), .45, "#ff5a3c", "glow", m.seg(10, 6))
    if m.hero:
        for k in range(8):
            zz = z + 4. + k * 3.
            r = 1.25 * (1 - (zz - z - 2.) / (PRU_SPIRE_TOP - z - 2.8)) + .12
            m.cylinder((0., 0., zz), "Z", r * 1.25, .35, "#9d9a96", "metal", 12)
    for index, (inset, eave, rise) in enumerate(PRU_STAGES):
        hx, hy = PRU_H[0] - inset, PRU_H[1] - inset
        lo = PRU_STAGES[index - 1][1] if index else 0.
        m.solid((-hx - .5, -hy - .5, lo), (hx + .5, hy + .5, eave + rise))
    m.solid((-2.4, -2.4, z), (2.4, 2.4, PRU_SPIRE_TOP))


CRAIN_SHIFT = (3.65, -2.4)
CRAIN_DIR = math.radians(133.)
CRAIN_PARTS = (
    (((16.0, -20.2), (8.6, -13.7), (8.0, -13.1), (-13.8, 8.4), (-23.3, 17.7), (-22.5, -20.7), (4.0, -20.3)), 172.4, 75.),
    (((-19.4, 21.5), (-10.0, 12.2), (-13.8, 8.4), (8.0, -13.1), (9.2, -11.9), (15.7, -5.4), (15.7, -2.1), (15.3, 16.9),
      (15.1, 25.5), (-22.9, 25.0)), 177.4, 73.),
    (((-10.0, 12.2), (-13.8, 8.4), (-23.3, 17.7), (-21.4, 19.6), (-19.4, 21.5)), 152.5, 0.),
)
CRAIN_SPANDREL, CRAIN_GLASS, CRAIN_ROOF, CRAIN_MULLION = "#e2e2e8", "#66717c", "#8e98a1", "#d5d8dc"
CRAIN_FLOOR = 3.95


class Part:
    def __init__(self, ring: Sequence[Flat], top: float, drop: float) -> None:
        self.ring = ccw(shifted(ring, *CRAIN_SHIFT))
        self.top = top
        self.drop = drop
        ex, ey = math.sin(CRAIN_DIR), math.cos(CRAIN_DIR)
        self.axis = (ex, ey)
        projections = [ex * x + ey * y for x, y in self.ring]
        self.p0, self.p1 = min(projections), max(projections)

    def roof(self, x: float, y: float) -> float:
        if self.drop <= 0:
            return self.top
        p = self.axis[0] * x + self.axis[1] * y
        return self.top - self.drop * (p - self.p0) / (self.p1 - self.p0)

    def low(self) -> float:
        return self.top - self.drop


def edge_key(a: Flat, b: Flat) -> Tuple[Tuple[int, int], Tuple[int, int]]:
    return (round(a[0] * 10), round(a[1] * 10)), (round(b[0] * 10), round(b[1] * 10))


def crain(m: Model, w: float, d: float, h: float) -> None:
    parts = [Part(*spec) for spec in CRAIN_PARTS]
    owners: dict[Tuple[Tuple[int, int], Tuple[int, int]], Part] = {}
    for part in parts:
        for e, a in enumerate(part.ring):
            b = part.ring[(e + 1) % len(part.ring)]
            owners[edge_key(a, b)] = part
    split = 1.55
    levels = floor_levels(0., 180., CRAIN_FLOOR, split) if not m.far else [0., 6.] + [z for z in range(20, 181, 20)]
    levels[1] = max(levels[1], 6.) if not m.far else levels[1]
    for part in parts:
        for e, a in enumerate(part.ring):
            b = part.ring[(e + 1) % len(part.ring)]
            neighbour = owners.get(edge_key(b, a))
            low = (neighbour.roof(*a), neighbour.roof(*b)) if neighbour is not None else (0., 0.)
            top = (part.roof(*a), part.roof(*b))
            if top[0] <= low[0] + 1e-3 and top[1] <= low[1] + 1e-3:
                continue
            span = math.hypot(b[0] - a[0], b[1] - a[1])
            cols = max(1, round(span / .75)) if m.hero else 1

            def look(k: int, c: int, e: int = e) -> Look:
                if m.far:
                    return ("#3e464e", "glass") if k == 0 else ("#b9bdc3", "concrete")
                if k == 0:
                    return "#3e464e", "glass"
                if (k - 1) % 2 == 0:
                    return CRAIN_SPANDREL, "concrete"
                if m.hero and c % 4 == 0:
                    return CRAIN_MULLION, "metal"
                return ("#75808b", "glass") if m.hero and hashed(e, k, c // 4) > .9 else (CRAIN_GLASS, "glass")


            panel_wall(m, a, b, levels, low, top, look, cols)
        cap3(m, part.ring, part.roof, (CRAIN_ROOF if part.drop > 0 else "#a7a7a3", "glass" if part.drop > 0 else "concrete"))
        if part.drop > 0 and not m.far:
            crain_contours(m, part)
    crain_solids(m, parts)


def crain_contours(m: Model, part: Part) -> None:
    ex, ey = part.axis
    rise = part.drop / (part.p1 - part.p0)
    normal = unit((ex * rise, ey * rise, 1.))
    strike = (-ey, ex)
    step = CRAIN_FLOOR if m.hero else CRAIN_FLOOR * 2
    z = part.low() + step
    while z < part.top - .5:
        p = part.p0 + (part.top - z) / part.drop * (part.p1 - part.p0)
        hits = []
        ring = part.ring
        for i, a in enumerate(ring):
            b = ring[(i + 1) % len(ring)]
            pa, pb = ex * a[0] + ey * a[1], ex * b[0] + ey * b[1]
            if (pa - p) * (pb - p) < 0:
                t = (p - pa) / (pb - pa)
                x, y = a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
                hits.append((x * strike[0] + y * strike[1], x, y))
        hits.sort()
        for (_, x0, y0), (_, x1, y1) in zip(hits[0::2], hits[1::2]):
            bar(m, (x0, y0, part.roof(x0, y0)), (x1, y1, part.roof(x1, y1)), normal, .35 if m.hero else .5, .12,
                CRAIN_MULLION, "metal")
        z += step


def crain_solids(m: Model, parts: Sequence[Part]) -> None:
    gx = [x for part in parts for x, _ in part.ring]
    gy = [y for part in parts for _, y in part.ring]
    for part in parts:
        xs = [x for x, _ in part.ring]
        ys = [y for _, y in part.ring]
        m.solid((min(xs), min(ys), 0.), (max(xs), max(ys), part.low()))
        if part.drop <= 0:
            continue
        samples = [(min(xs) + (max(xs) - min(xs)) * i / 24, min(ys) + (max(ys) - min(ys)) * j / 24)
                   for i in range(25) for j in range(25)]
        inside_pts = [pt for pt in samples if point_in(pt, part.ring)]
        z = part.low()
        while z < part.top - 1e-3:
            z1 = min(part.top, z + 12.)
            above = [pt for pt in inside_pts if part.roof(*pt) > z]
            if above:
                m.solid((max(min(gx), min(x for x, _ in above) - 2.), max(min(gy), min(y for _, y in above) - 2.), z),
                        (min(max(gx), max(x for x, _ in above) + 2.), min(max(gy), max(y for _, y in above) + 2.), z1))
            z = z1


def point_in(pt: Flat, ring: Sequence[Flat]) -> bool:
    x, y = pt
    hit = False
    for i, a in enumerate(ring):
        b = ring[i - 1]
        if (a[1] > y) != (b[1] > y) and x < a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]):
            hit = not hit
    return hit


def simplify(ring: Sequence[Flat], tol: float) -> list[Flat]:
    points = list(ring)
    if tol <= 0 or len(points) <= 4:
        return points

    def reduce(chain: list[Flat]) -> list[Flat]:
        if len(chain) <= 2:
            return chain
        a, b = chain[0], chain[-1]
        dx, dy = b[0] - a[0], b[1] - a[1]
        length = math.hypot(dx, dy) or 1e-9
        worst, index = 0., 0
        for i, q in enumerate(chain[1:-1], 1):
            dist = abs(dy * (q[0] - a[0]) - dx * (q[1] - a[1])) / length
            if dist > worst:
                worst, index = dist, i
        if worst <= tol:
            return [a, b]
        return reduce(chain[:index + 1])[:-1] + reduce(chain[index:])

    far = max(range(len(points)), key=lambda i: math.hypot(points[i][0] - points[0][0], points[i][1] - points[0][1]))
    first = reduce(points[:far + 1])
    second = reduce(points[far:] + [points[0]])
    return first[:-1] + second[:-1]


Mass = Tuple[Sequence[Flat], float]


def cover(point: Flat, masses: Sequence[Mass], skip: int) -> float:
    best = 0.
    for i, (ring, height) in enumerate(masses):
        if i != skip and height > best and point_in(point, ring):
            best = height
    return best


def stacked(m: Model, masses: Sequence[Mass], storey: float, split: float, base: float,
            look: Callable[[int, int, int, int], Look], cols: Callable[[float], int],
            roof: Callable[[int], Look]) -> None:
    for index, (ring, height) in enumerate(masses):
        for e, a in enumerate(ring):
            b = ring[(e + 1) % len(ring)]
            span = math.hypot(b[0] - a[0], b[1] - a[1])
            if span < 1e-3:
                continue
            nx, ny = (b[1] - a[1]) / span, -(b[0] - a[0]) / span
            low = cover(((a[0] + b[0]) / 2 + nx * .4, (a[1] + b[1]) / 2 + ny * .4), masses, index)
            if low >= height - 1e-3:
                continue
            levels = [0., base] + floor_levels(base, height, storey, split)[1:] if base > 0 else \
                floor_levels(0., height, storey, split)
            panel_wall(m, a, b, levels, (low, low), (height, height),
                       lambda k, c: look(index, e, k, c), cols(span))
        cap3(m, ring, lambda x, y: height, roof(index))


def ledge_fins(m: Model, ring: Sequence[Flat], z0: float, z1: float, spacing: float, depth: float, color: str,
               part: str, min_span: float = 4.) -> None:
    for e, a in enumerate(ring):
        b = ring[(e + 1) % len(ring)]
        span = math.hypot(b[0] - a[0], b[1] - a[1])
        if span < min_span:
            continue
        tx, ty = (b[0] - a[0]) / span, (b[1] - a[1]) / span
        count = max(1, round(span / spacing))
        for c in range(1, count):
            u = c / count
            fin(m, (a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u), (ty, -tx), .12, depth, z0, z1, color, part)


TRUMP_SHIFT = (-3.0, -2.2)
TRUMP_PARTS = (
    (((17.7, -13.1), (41.5, 9.2), (41.5, 20.9), (41.4, 23.7), (39.7, 25.0), (39.2, 38.9), (38.9, 41.5), (37.9, 43.6),
      (36.4, 45.6), (34.3, 47.5), (32.2, 48.8), (29.6, 49.6), (26.9, 50.1), (24.0, 49.7), (21.6, 48.9), (19.4, 47.4),
      (5.1, 34.4), (-0.7, 28.7), (-5.5, 24.4), (-2.8, 25.1), (6.9, 33.7), (9.9, 35.4), (13.1, 36.5), (16.0, 36.6),
      (18.8, 36.0), (21.4, 34.9), (23.3, 33.4), (24.5, 32.0), (25.6, 29.8), (26.0, 26.8), (26.3, 12.8), (28.3, 11.5),
      (28.6, -1.6), (17.8, -11.4)), 60.),
    (((-15.6, -44.3), (-17.7, -45.2), (-20.3, -45.7), (-23.4, -45.5), (-26.1, -44.6), (-28.8, -43.3), (-30.5, -41.3),
      (-32.2, -39.2), (-33.0, -37.3), (-33.5, -35.2), (-33.7, -31.0), (-34.0, -21.3), (-35.1, -20.1), (-35.5, -4.7),
      (-23.9, 6.9), (-14.9, 15.4), (-5.5, 24.4), (-2.8, 25.1), (6.9, 33.7), (9.9, 35.4), (13.1, 36.5), (16.0, 36.6),
      (18.8, 36.0), (21.4, 34.9), (23.3, 33.4), (24.5, 32.0), (25.6, 29.8), (26.0, 26.8), (26.3, 12.8), (28.3, 11.5),
      (28.6, -1.6), (17.8, -11.4), (17.7, -13.1)), 120.),
    (((-3.9, -29.9), (11.8, -14.6), (14.9, -14.0), (28.6, -1.6), (28.3, 11.5), (26.3, 12.8), (26.0, 26.8), (25.6, 29.8),
      (24.5, 32.0), (23.3, 33.4), (21.4, 34.9), (18.8, 36.0), (16.0, 36.6), (13.1, 36.5), (9.9, 35.4), (6.9, 33.7),
      (-2.8, 25.1), (-7.2, 21.2), (-8.8, 16.1), (-21.7, 3.6), (-21.5, -8.3), (-20.6, -9.7), (-20.4, -21.1),
      (-19.7, -24.4), (-18.4, -27.0), (-16.6, -28.9), (-14.5, -29.9), (-11.3, -31.0), (-7.4, -31.0)), 200.),
    (((-8.8, 16.1), (-3.9, 20.9), (-0.5, 22.1), (2.8, 22.2), (6.0, 21.4), (8.8, 19.7), (10.7, 17.7), (12.3, 14.5),
      (12.8, 11.5), (12.7, 1.1), (14.8, -1.3), (14.6, -11.9), (11.8, -14.6), (-3.9, -29.9), (-7.4, -31.0),
      (-11.3, -31.0), (-14.5, -29.9), (-16.6, -28.9), (-18.4, -27.0), (-19.7, -24.4), (-20.4, -21.1), (-20.6, -9.7),
      (-21.5, -8.3), (-21.7, 3.6)), 345.),
    (((11.5, 11.1), (11.1, 13.8), (9.9, 16.5), (8.4, 18.2), (6.0, 19.6), (3.5, 20.5), (0.8, 20.6), (-1.8, 20.0),
      (-4.1, 19.1), (-6.2, 17.4), (-7.6, 15.1), (-8.0, 12.6), (-7.8, -2.1), (-7.1, -4.0), (-5.9, -5.3), (-4.4, -5.8),
      (-2.5, -5.7), (-1.1, -5.0), (9.1, 4.5), (10.1, 6.1), (11.2, 8.3)), 357.),
)
TRUMP_SPIRE = (4.9, 13.9, ((23., 1.45, 1.4), (20., 1.1, 1.05), (23., .72, .3)))
TRUMP_GLASS, TRUMP_GLASS_ALT, TRUMP_STEEL, TRUMP_LOBBY = "#6f8e9c", "#7c9aa7", "#b3bcc2", "#3f4d55"


def trump(m: Model, w: float, d: float, h: float) -> None:
    tol = 2.2 if m.far else (.9 if not m.hero else .2)
    masses: list[Mass] = [(ccw(simplify(shifted(ring, *TRUMP_SHIFT), tol)), height) for ring, height in TRUMP_PARTS]

    def look(index: int, e: int, k: int, c: int) -> Look:
        if m.far:
            return TRUMP_GLASS, "glass"
        if k == 0:
            return TRUMP_LOBBY, "glass"
        if (k - 1) % 2 == 0:
            return TRUMP_STEEL, "metal"
        if m.hero and c % 3 == 0:
            return TRUMP_STEEL, "metal"
        return (TRUMP_GLASS_ALT, "glass") if m.hero and hashed(index, e, k, c // 3) > .9 else (TRUMP_GLASS, "glass")

    storey = 3.52 if m.hero else (7.04 if not m.far else 60.)
    stacked(m, masses, storey, .7 if not m.far else 0., 7.5 if not m.far else 0., look,
            (lambda span: max(1, round(span / .8))) if m.hero else (lambda span: 1),
            lambda index: ("#9aa2a6", "concrete") if index < 4 else ("#7f8a90", "metal"))
    if not m.far:
        for index, (ring, height) in enumerate(masses):
            low = 7.5 if index < 2 else (masses[index - 1][1] if index < 4 else 345.)
            ledge_fins(m, ring, low, height, 3.0 if not m.hero else 1.5, .32, TRUMP_STEEL, "metal")
            if index < 4:
                parapet_ring(m, ring, height, .5, 1.1, TRUMP_STEEL)
    x, y, stages = TRUMP_SPIRE
    x, y = x + TRUMP_SHIFT[0], y + TRUMP_SHIFT[1]
    mast(m, x, y, 357., stages, "#c8ccd0", light="#ff5a3c")
    for index, (ring, height) in enumerate(masses):
        xs = [p[0] for p in ring]
        ys = [p[1] for p in ring]
        low = 0. if index < 2 else masses[index - 1][1] - 1.
        m.solid((min(xs), min(ys), low), (max(xs), max(ys), height + (1.1 if index < 4 else 0.)))
    m.solid((x - 1.5, y - 1.5, 357.), (x + 1.5, y + 1.5, 357. + sum(s[0] for s in stages)))


def parapet_ring(m: Model, ring: Sequence[Flat], z: float, thick: float, rise: float, color: str) -> None:
    for e, a in enumerate(ring):
        b = ring[(e + 1) % len(ring)]
        span = math.hypot(b[0] - a[0], b[1] - a[1])
        if span < .3:
            continue
        nx, ny = (b[1] - a[1]) / span, -(b[0] - a[0]) / span
        inner_a = (a[0] - nx * thick, a[1] - ny * thick)
        inner_b = (b[0] - nx * thick, b[1] - ny * thick)
        convex(m, [(a[0], a[1], z), (b[0], b[1], z), (b[0], b[1], z + rise), (a[0], a[1], z + rise),
                   (inner_a[0], inner_a[1], z + rise), (inner_b[0], inner_b[1], z + rise)],
               ((0, 1, 2, 3), (3, 2, 5, 4)), color, "metal")


REGIS_SHIFT = (-7.85, 0.25)
REGIS_STEMS = ((-45.1, -9.7, -18.6, 18.3, 349., 93), (-18.6, -12.5, 8.0, 14.9, 259., 71), (8.0, -16.4, 34.4, 11.5, 179., 47))
REGIS_PODIUM = ((34.4, -23.1, 60.8, 9.7, 59.), (-19.0, 14.9, 6.4, 24.0, 21.))
REGIS_TONES = ("#2a6f8a", "#327b94", "#3d869c", "#4a8fa3", "#5b98aa", "#3a7a90", "#2f7088")
REGIS_FRAME, REGIS_SOFFIT, REGIS_SWAY = "#c9d3d8", "#1c2a31", 1.35
REGIS_BLOW = (301., 309.5)


def regis_inset(z: float, period: float) -> float:
    phase = (z / period) % 2.
    return REGIS_SWAY * (phase if phase <= 1. else 2. - phase)


def regis_stem(m: Model, x0: float, y0: float, x1: float, y1: float, top: float, floors: int,
               neighbours: dict[str, float], index: int) -> None:
    storey = top / floors
    period = storey * (10 if index == 0 else 9)
    if m.far:
        cuts = [0.] + [period * k for k in range(1, int(top / period) + 1) if period * k < top - 4.] + [top]
    else:
        cuts = [0.] + [z for z in floor_levels(0., top, storey * (1 if m.hero else 2), 0.)[1:-1]] + [top]
        marks = sorted(set(cuts + [period * k for k in range(1, int(top / period) + 1) if period * k < top - 1.]))
        cuts = marks

    def corner(z: float) -> list[Vec]:
        i = regis_inset(z, period)
        w = i if neighbours.get("W", 0.) < z else 0.
        e = i if neighbours.get("E", 0.) < z else 0.
        return [(x0 + w, y0 + i, z), (x1 - e, y0 + i, z), (x1 - e, y1 - i, z), (x0 + w, y1 - i, z)]

    sides = ("S", "E", "N", "W")
    for k, side in enumerate(sides):
        hidden = neighbours.get(side, 0.)
        cols = (max(2, round((x1 - x0 if side in "SN" else y1 - y0) / 1.6)) if m.hero
                else (3 if not m.far else 1))
        for z0, z1 in zip(cuts, cuts[1:]):
            if z1 <= hidden + 1e-3:
                continue
            if z0 < hidden:
                z0 = hidden
            c0, c1 = corner(z0), corner(z1)
            a0, b0 = c0[k], c0[(k + 1) % 4]
            a1, b1 = c1[k], c1[(k + 1) % 4]
            blow = index == 0 and REGIS_BLOW[0] <= z0 < REGIS_BLOW[1]
            band = int(z0 / period)

            def look(i: int, j: int, band: int = band, blow: bool = blow, z0: float = z0, k: int = k) -> Look:
                if blow:
                    return REGIS_SOFFIT, "paint"
                if z0 < 6.:
                    return "#22333b", "glass"
                tone = REGIS_TONES[(j + band * 3 + k * 2 + index) % len(REGIS_TONES)]
                if m.hero and hashed(index, k, int(z0 * 10), j) > .93:
                    return shade(tone, 1.12), "glass"
                return tone, "glass"

            if m.far:
                taper_grid(m, a0, b0, a1, b1, [z0, z1], cols, look)
            else:
                taper_grid(m, a0, b0, a1, b1, [z0, z1 - .45, z1], cols,
                           lambda i, j: look(i, j) if i == 0 else (REGIS_FRAME, "metal"))
    c = corner(top)
    cap(m, [(p[0], p[1]) for p in c], top, ("#7f8d93", "concrete"))
    if not m.far:
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        m.box((cx - 6., cy - 4., top), (cx + 6., cy + 4., top + 3.), "#66737a", "metal")
    if index == 0 and not m.far:
        inner = 4.5
        m.box((x0 + inner, y0 + inner, REGIS_BLOW[0]), (x1 - inner, y1 - inner, REGIS_BLOW[1]), "#2b3a42", "paint")


def st_regis(m: Model, w: float, d: float, h: float) -> None:
    stems = [(x0 + REGIS_SHIFT[0], y0 + REGIS_SHIFT[1], x1 + REGIS_SHIFT[0], y1 + REGIS_SHIFT[1], top, floors)
             for x0, y0, x1, y1, top, floors in REGIS_STEMS]
    for index, (x0, y0, x1, y1, top, floors) in enumerate(stems):
        neighbours: dict[str, float] = {}
        if index > 0:
            neighbours["W"] = stems[index - 1][4]
        if index < len(stems) - 1:
            neighbours["E"] = stems[index + 1][4]
        if index == 2:
            neighbours["E"] = REGIS_PODIUM[0][4]
        regis_stem(m, x0, y0, x1, y1, top, floors, neighbours, index)
    for x0, y0, x1, y1, top in REGIS_PODIUM:
        x0, y0, x1, y1 = x0 + REGIS_SHIFT[0], y0 + REGIS_SHIFT[1], x1 + REGIS_SHIFT[0], y1 + REGIS_SHIFT[1]
        storey = 5.36
        levels = [0., 6.] + floor_levels(6., top, storey, .8)[1:] if not m.far else [0., top]
        banded(m, rect(x0, y0, x1, y1), levels,
               [("#22333b", "glass")] + [((REGIS_FRAME, "metal") if i % 2 == 0 else (REGIS_TONES[2], "glass"))
                                         for i in range(len(levels) - 2)] if not m.far else [(REGIS_TONES[1], "glass")],
               top=("#6f7b80", "concrete"))
        m.solid((x0, y0, 0.), (x1, y1, top))
    for x0, y0, x1, y1, top, floors in stems:
        m.solid((x0, y0, 0.), (x1, y1, top + (3. if not m.far else 0.)))


def masonry(m: Model, masses: Sequence[Mass], storey: float, base: float, stone: str, window: str, sill: str,
            pitch: float, fine: float, cornice: float = 1.2) -> None:
    group = 1 if m.hero else 2
    band = storey * group

    def look(index: int, e: int, k: int, c: int) -> Optional[Look]:
        if m.far:
            return (window, "glass") if k == 0 else (stone, "masonry")
        if k == 0:
            return "#3a3f44", "glass"
        if (k - 1) % 2 == 1:
            return sill, "masonry"
        return (window, "glass") if c % 2 == 1 else (stone, "masonry")

    for index, (ring, height) in enumerate(masses):
        for e, a in enumerate(ring):
            b = ring[(e + 1) % len(ring)]
            span = math.hypot(b[0] - a[0], b[1] - a[1])
            if span < 1e-3:
                continue
            nx, ny = (b[1] - a[1]) / span, -(b[0] - a[0]) / span
            low = cover(((a[0] + b[0]) / 2 + nx * .4, (a[1] + b[1]) / 2 + ny * .4), masses, index)
            if low >= height - 1e-3:
                continue
            top = height - cornice
            if m.far:
                levels = [0., base, height] if low < base else [low, height]
                panel_wall(m, a, b, levels, (low, low), (height, height),
                           lambda k, c: look(index, e, k if low < base else 1, c), 1)
                continue
            levels = [0., base] + floor_levels(base, top, band, band - .7)[1:] + [height]
            step = fine if m.hero else pitch
            count = max(1, 2 * round(span / step) + 1) if span > step else 1
            panel_wall(m, a, b, levels, (low, low), (height, height),
                       lambda k, c: (stone, "masonry") if k == len(levels) - 2
                       else (look(index, e, k, c) if (k == 0 or (k - 1) % 2 == 0) else None), count)
            panel_wall(m, a, b, levels, (low, low), (height, height),
                       lambda k, c: look(index, e, k, c)
                       if k > 0 and (k - 1) % 2 == 1 and k != len(levels) - 2 else None, 1)
        cap3(m, ring, lambda x, y: height, ("#8f8a82", "concrete"))
        if not m.far:
            parapet_ring(m, ring, height, .6, .9 if m.hero else .7, sill)


WRIGLEY_SHIFT = (24.5, -17.9)
WRIGLEY_SOUTH = ((-11.3, 14.5), (-17.3, 13.2), (-31.8, 9.9), (-57.2, 3.6), (-56.3, -23.6), (-33.4, -20.4),
                 (-30.6, -16.2), (-25.2, -8.2), (-18.3, 1.9), (-10.5, 13.6))
WRIGLEY_NORTH = ((-4.6, 33.0), (1.0, 34.3), (9.8, 57.4), (8.9, 59.4), (-43.8, 57.7), (-58.8, 57.3), (-57.7, 20.3),
                 (-30.8, 26.8))
WRIGLEY_TOWER = ((-25.2, -8.2), (-18.3, 1.9), (-28.3, 8.6), (-35.1, -1.5))
WRIGLEY_H, WRIGLEY_TOP = 89.6, 133.5
WRIGLEY_WHITE, WRIGLEY_SHADOW, WRIGLEY_WINDOW = "#f1eee6", "#dcd7cc", "#4c5761"
WRIGLEY_BRIDGES = (((-30.2, 10.2), (-29.6, 27.0), 2.6, 10.5, 14.5), ((-15.8, 13.6), (-1.6, 33.5), 2.8, 60.5, 64.5))


def wrigley(m: Model, w: float, d: float, h: float) -> None:
    south = ccw(shifted(WRIGLEY_SOUTH, *WRIGLEY_SHIFT))
    north = ccw(shifted(WRIGLEY_NORTH, *WRIGLEY_SHIFT))
    masses: list[Mass] = [(south, WRIGLEY_H), (north, WRIGLEY_H)]
    masonry(m, masses, 4.6, 7.5, WRIGLEY_WHITE, WRIGLEY_WINDOW, WRIGLEY_SHADOW, 2.8, .7)
    for a, b, width, z0, z1 in WRIGLEY_BRIDGES:
        a = (a[0] + WRIGLEY_SHIFT[0], a[1] + WRIGLEY_SHIFT[1])
        b = (b[0] + WRIGLEY_SHIFT[0], b[1] + WRIGLEY_SHIFT[1])
        bar(m, (a[0], a[1], z0), (b[0], b[1], z0), (0., 0., 1.), width, z1 - z0, WRIGLEY_WHITE, "masonry")
        if not m.far:
            span = math.hypot(b[0] - a[0], b[1] - a[1])
            tx, ty = (b[0] - a[0]) / span, (b[1] - a[1]) / span
            for side in (-1, 1):
                ox, oy = -ty * side * (width / 2 + .01), tx * side * (width / 2 + .01)
                bar(m, (a[0] + ox + tx * 1.5, a[1] + oy + ty * 1.5, z0 + 1.), (b[0] + ox - tx * 1.5, b[1] + oy - ty * 1.5, z0 + 1.),
                    (0., 0., 1.), .02, 2., WRIGLEY_WINDOW, "glass")
    tower = ccw(shifted(WRIGLEY_TOWER, *WRIGLEY_SHIFT))
    cx = sum(p[0] for p in tower) / 4
    cy = sum(p[1] for p in tower) / 4
    wrigley_tower(m, tower, cx, cy)
    for ring in (south, north):
        xs = [p[0] for p in ring]
        ys = [p[1] for p in ring]
        m.solid((min(xs), min(ys), 0.), (max(xs), max(ys), WRIGLEY_H + .7))
    m.solid((cx - 8.6, cy - 8.6, WRIGLEY_H), (cx + 8.6, cy + 8.6, 109.))
    m.solid((cx - 6.6, cy - 6.6, 109.), (cx + 6.6, cy + 6.6, 124.))
    m.solid((cx - 3., cy - 3., 124.), (cx + 3., cy + 3., WRIGLEY_TOP))


def wrigley_tower(m: Model, tower: Sequence[Flat], cx: float, cy: float) -> None:
    angle = math.atan2(tower[1][1] - tower[0][1], tower[1][0] - tower[0][0])
    half = math.hypot(tower[1][0] - tower[0][0], tower[1][1] - tower[0][1]) / 2

    def square(r: float) -> list[Flat]:
        return [(cx + r * math.sqrt(2) * math.cos(angle + math.pi / 4 + k * math.pi / 2),
                 cy + r * math.sqrt(2) * math.sin(angle + math.pi / 4 + k * math.pi / 2)) for k in range(4)]

    def octagon(r: float) -> list[Flat]:
        return [(cx + r * math.cos(angle + math.pi / 8 + k * math.pi / 4),
                 cy + r * math.sin(angle + math.pi / 8 + k * math.pi / 4)) for k in range(8)]

    shaft = square(half)
    storey = 4.2
    levels = [WRIGLEY_H] + [WRIGLEY_H + storey * k for k in range(1, 5)] + [109.] if not m.far else [WRIGLEY_H, 109.]
    banded(m, shaft, levels, [((WRIGLEY_WHITE, "masonry") if i % 2 == 0 else (WRIGLEY_SHADOW, "masonry"))
                              for i in range(len(levels) - 1)], top=(WRIGLEY_SHADOW, "masonry"),
           cols=(lambda span: 5) if not m.far else None,
           cell=(lambda e, i, k: (WRIGLEY_WINDOW, "glass") if i % 2 == 1 and k < len(levels) - 2 else
                 (WRIGLEY_WHITE, "masonry")) if not m.far else None)
    if not m.far:
        for k in range(4):
            a, b = shaft[k], shaft[(k + 1) % 4]
            mx, my = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
            nx, ny = (b[1] - a[1]) / (2 * half), -(b[0] - a[0]) / (2 * half)
            centre = (mx + nx * .15, my + ny * .15, 104.)
            m.cylinder(centre, Vector3((nx, ny, 0.)), 3.1, .3, "#2c2d2f", "metal", m.seg(32, 16))
            m.cylinder((mx + nx * .3, my + ny * .3, 104.), Vector3((nx, ny, 0.)), 2.7, .2, "#f7f4ea", "paint",
                       m.seg(32, 16))
            if m.hero:
                for hand, length, turn in ((0, 1.9, .35), (1, 2.4, 1.9)):
                    ex, ey = math.cos(turn), math.sin(turn)
                    tx, ty = -ny, nx
                    tip = (mx + nx * .45 + tx * ex * length, my + ny * .45 + ty * ex * length, 104. + ey * length)
                    bar(m, (mx + nx * .45, my + ny * .45, 104.), tip, (nx, ny, 0.), .18 if hand else .26, .05,
                        "#1c1c1e", "metal")
        for k, (px, py) in enumerate(shaft):
            m.box((px - .9, py - .9, 109.), (px + .9, py + .9, 113.), WRIGLEY_WHITE, "masonry")
            m.cylinder((px, py, 114.2), "Z", .5, 2.4, WRIGLEY_WHITE, "masonry", m.seg(12, 6), top=.05)
    lower = octagon(6.4)
    upper = octagon(4.4)
    if m.far:
        m.prism(lower, 109., 117., WRIGLEY_WHITE, "masonry")
        m.prism(upper, 117., 124., WRIGLEY_WHITE, "masonry")
    else:
        banded(m, lower, [109., 110.2, 116., 117.], [(WRIGLEY_SHADOW, "masonry"), (WRIGLEY_WHITE, "masonry"),
                                                     (WRIGLEY_SHADOW, "masonry")], top=(WRIGLEY_SHADOW, "masonry"),
               cols=lambda span: 3,
               cell=lambda e, i, k: (WRIGLEY_WINDOW, "glass") if k == 1 and i == 1 else
               ((WRIGLEY_SHADOW, "masonry") if k != 1 else (WRIGLEY_WHITE, "masonry")))
        for x, y in octagon(6.1):
            m.cylinder((x, y, 113.), "Z", .45, 6., WRIGLEY_WHITE, "masonry", m.seg(12, 6))
        banded(m, upper, [117., 118., 123., 124.], [(WRIGLEY_SHADOW, "masonry"), (WRIGLEY_WHITE, "masonry"),
                                                   (WRIGLEY_SHADOW, "masonry")], top=(WRIGLEY_SHADOW, "masonry"),
               cols=lambda span: 3,
               cell=lambda e, i, k: (WRIGLEY_WINDOW, "glass") if k == 1 and i == 1 else
               ((WRIGLEY_SHADOW, "masonry") if k != 1 else (WRIGLEY_WHITE, "masonry")))
    m.sphere((cx, cy, 124.), 3.6, WRIGLEY_WHITE, "masonry", m.seg(20, 10))
    m.cylinder((cx, cy, 128.), "Z", 1.1, 2.2, WRIGLEY_WHITE, "masonry", m.seg(12, 8))
    m.cylinder((cx, cy, 131.2), "Z", .7, 4.6, "#c8b27a", "metal", m.seg(10, 6), top=.08)


TRIBUNE_SHIFT = (8.85, 9.65)
TRIBUNE_RING = ((-20.0, 5.8), (1.8, 6.1), (6.0, 3.0), (6.2, -21.0), (1.8, -24.7), (-18.9, -25.5), (-23.7, -22.6),
                (-23.9, 2.6))
TRIBUNE_SHAFT, TRIBUNE_TOP = 106., 141.
TRIBUNE_STONE, TRIBUNE_SHADOW, TRIBUNE_WINDOW = "#cfc6b6", "#b8ae9d", "#4a4f55"


def tribune(m: Model, w: float, d: float, h: float) -> None:
    ring = ccw(shifted(TRIBUNE_RING, *TRIBUNE_SHIFT))
    masonry(m, [(ring, TRIBUNE_SHAFT)], 4.0, 9., TRIBUNE_STONE, TRIBUNE_WINDOW, TRIBUNE_SHADOW, 2.6, .34, cornice=2.)
    if not m.far:
        ledge_fins(m, ring, 9., TRIBUNE_SHAFT + 1.5, 3.4, .55, TRIBUNE_SHADOW, "masonry", min_span=8.)
    octagon = [(9.6 * math.cos(math.pi / 8 + k * math.pi / 4), 9.6 * math.sin(math.pi / 8 + k * math.pi / 4))
               for k in range(8)]
    inner = [(7.4 * math.cos(math.pi / 8 + k * math.pi / 4), 7.4 * math.sin(math.pi / 8 + k * math.pi / 4))
             for k in range(8)]
    crown_top = 129.
    if m.far:
        m.prism(octagon, TRIBUNE_SHAFT, crown_top, TRIBUNE_STONE, "masonry")
        m.prism(inner, crown_top, 134., TRIBUNE_STONE, "masonry")
    else:
        levels = [TRIBUNE_SHAFT, 110., 125.5, crown_top]
        banded(m, octagon, levels, [(TRIBUNE_SHADOW, "masonry"), (TRIBUNE_STONE, "masonry"), (TRIBUNE_SHADOW, "masonry")],
               top=(TRIBUNE_SHADOW, "masonry"), cols=lambda span: 3,
               cell=lambda e, i, k: ("#2e3236", "glass") if k == 1 and i == 1 else
               ((TRIBUNE_SHADOW, "masonry") if k != 1 else (TRIBUNE_STONE, "masonry")))
        banded(m, inner, [crown_top, 133.5, 134.5], [(TRIBUNE_STONE, "masonry"), (TRIBUNE_SHADOW, "masonry")],
               top=(TRIBUNE_SHADOW, "masonry"))
    for k, (x, y) in enumerate(octagon):
        m.cylinder((x, y, crown_top + 3.5), "Z", .55, 7., TRIBUNE_STONE, "masonry", m.seg(8, 6), top=.05)
    for k, (x, y) in enumerate(inner):
        m.cylinder((x, y, 134.5 + 3.25), "Z", .4, 6.5, TRIBUNE_STONE, "masonry", m.seg(8, 6), top=.04)
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    corners = [(max(xs) - 1.5, max(ys) - 1.5), (min(xs) + 1.5, max(ys) - 1.5), (min(xs) + 1.5, min(ys) + 1.5),
               (max(xs) - 1.5, min(ys) + 1.5)]
    for k, (x, y) in enumerate(corners):
        target = octagon[(2 * k) % 8]
        mid = octagon[(2 * k + 1) % 8]
        for to in (target, mid):
            heading = unit((to[0] - x, to[1] - y, 0.))
            side = (-heading[1], heading[0], 0.)
            bar(m, (x, y, TRIBUNE_SHAFT + 1.), (to[0], to[1], crown_top - 6.), side, .7, .7, TRIBUNE_STONE, "masonry",
                front_only=m.far)
        m.box((x - 1.3, y - 1.3, TRIBUNE_SHAFT), (x + 1.3, y + 1.3, TRIBUNE_SHAFT + 5.), TRIBUNE_STONE, "masonry")
        m.cylinder((x, y, TRIBUNE_SHAFT + 8.5), "Z", .9, 7., TRIBUNE_STONE, "masonry", m.seg(8, 6), top=.06)
        if m.hero:
            for j in range(4):
                angle = j * math.pi / 2 + math.pi / 4
                m.cylinder((x + math.cos(angle) * 1.1, y + math.sin(angle) * 1.1, TRIBUNE_SHAFT + 6.5), "Z", .3, 3.,
                           TRIBUNE_STONE, "masonry", 6, top=.03)
    if m.hero:
        for e, start in enumerate(octagon):
            end = octagon[(e + 1) % 8]
            for t in (.25, .5, .75):
                m.cylinder((start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t, 118.), "Z", .22, 15.,
                           TRIBUNE_STONE, "masonry", 6)
    m.solid((min(xs) - .44, min(ys) - .44, 0.), (max(xs) + .44, max(ys) + .44, 124.))
    m.solid((-10.3, -10.3, 124.), (10.3, 10.3, TRIBUNE_TOP))


CBOT_SHIFT = (24.6, -20.4)
CBOT_BASE = ((-17.6, 44.7), (-18.1, 80.7), (0.3, 81.0), (1.2, 34.5), (1.0, 23.9), (7.1, 23.9), (7.2, -30.1), (3.7, -30.1),
             (3.8, -34.0), (-3.3, -34.1), (-3.2, -39.5), (-44.0, -40.2), (-44.1, -36.7), (-52.2, -36.8), (-52.2, -31.6),
             (-55.8, -31.7), (-56.4, 22.9), (-51.4, 22.9), (-52.1, 80.2), (-34.0, 80.6), (-33.0, 44.4))
CBOT_LOW = ((-33.0, 44.4), (-34.0, 80.6), (-18.1, 80.7), (-17.6, 44.7))
CBOT_TOWER = ((-45.4, 44.1), (-45.1, 25.4), (-4.8, 26.1), (-5.2, 44.9))
CBOT_CROWN = ((-41.9, 29.5), (-41.9, 39.7), (-40.7, 40.9), (-9.0, 41.6), (-7.7, 40.3), (-7.4, 30.1), (-8.8, 28.7),
              (-40.6, 28.5))
CBOT_BASE_H, CBOT_LOW_H, CBOT_TOWER_H, CBOT_EAVE, CBOT_PEAK, CBOT_TOP = 88., 18., 158., 163., 175., 184.
CBOT_STONE, CBOT_SHADOW, CBOT_WINDOW, CBOT_ROOF = "#bdb5a7", "#a79f92", "#454b51", "#7d8a86"


def cbot(m: Model, w: float, d: float, h: float) -> None:
    base = ccw(shifted(CBOT_BASE, *CBOT_SHIFT))
    low = ccw(shifted(CBOT_LOW, *CBOT_SHIFT))
    tower = ccw(shifted(CBOT_TOWER, *CBOT_SHIFT))
    crown = ccw(shifted(CBOT_CROWN, *CBOT_SHIFT))
    masses: list[Mass] = [(base, CBOT_BASE_H), (low, CBOT_LOW_H), (tower, CBOT_TOWER_H)]
    masonry(m, masses, 4.1, 10., CBOT_STONE, CBOT_WINDOW, CBOT_SHADOW, 5.6, .75, cornice=1.6)
    if not m.far:
        ledge_fins(m, tower, CBOT_BASE_H, CBOT_TOWER_H, 2.6, .45, CBOT_STONE, "masonry", min_span=10.)
    cx = sum(p[0] for p in crown) / len(crown)
    cy = sum(p[1] for p in crown) / len(crown)
    xs = [p[0] for p in crown]
    ys = [p[1] for p in crown]
    hx, hy = (max(xs) - min(xs)) / 2, (max(ys) - min(ys)) / 2
    if m.far:
        banded(m, crown, [CBOT_TOWER_H, CBOT_EAVE], [(CBOT_STONE, "masonry")])
    else:
        banded(m, crown, [CBOT_TOWER_H, CBOT_TOWER_H + 1., CBOT_EAVE - 1., CBOT_EAVE],
               [(CBOT_SHADOW, "masonry"), (CBOT_STONE, "masonry"), (CBOT_SHADOW, "masonry")],
               cols=lambda span: max(1, round(span / 3.)),
               cell=lambda e, i, k: (CBOT_WINDOW, "glass") if k == 1 and i % 2 == 1 else
               ((CBOT_SHADOW, "masonry") if k != 1 else (CBOT_STONE, "masonry")))
    ridge = hx - hy
    piece = bmesh.new()
    corners = [(cx - hx, cy - hy), (cx + hx, cy - hy), (cx + hx, cy + hy), (cx - hx, cy + hy)]
    eave = [piece.verts.new((x, y, CBOT_EAVE)) for x, y in corners]
    r0 = piece.verts.new((cx - ridge, cy, CBOT_PEAK))
    r1 = piece.verts.new((cx + ridge, cy, CBOT_PEAK))
    piece.faces.new((eave[0], eave[1], r1, r0))
    piece.faces.new((eave[1], eave[2], r1))
    piece.faces.new((eave[2], eave[3], r0, r1))
    piece.faces.new((eave[3], eave[0], r0))
    m.merge(piece, CBOT_ROOF, "metal", recalc=False)
    if not m.far:
        for t in (.2, .4, .6, .8):
            for sign in (-1, 1):
                x0 = cx - hx + 2 * hx * t
                bar(m, (x0, cy + sign * hy, CBOT_EAVE), (cx - ridge + 2 * ridge * t, cy, CBOT_PEAK),
                    unit((0., sign * (CBOT_PEAK - CBOT_EAVE), hy)), .35, .15, "#9aa7a2", "metal")
    statue_x, statue_y = cx, cy
    m.cylinder((statue_x, statue_y, CBOT_PEAK + .6), "Z", 1.5, 1.2, "#8f9a96", "metal", m.seg(12, 8))
    m.cylinder((statue_x, statue_y, CBOT_PEAK + 4.2), "Z", 1.15, 6., "#b8bec2", "metal", m.seg(14, 8), top=.55)
    m.sphere((statue_x, statue_y, CBOT_PEAK + 7.9), .55, "#b8bec2", "metal", m.seg(10, 6))
    m.cylinder((statue_x + .6, statue_y, CBOT_PEAK + 7.6), "Z", .18, 2.8, "#b8bec2", "metal", m.seg(6, 4), top=.05)
    if not m.far:
        north = max(p[1] for p in tower)
        m.cylinder((cx, north + .2, CBOT_BASE_H - 6.), Vector3((0., 1., 0.)), 3.2, .4, "#2c2d2f", "metal", m.seg(28, 16))
        m.cylinder((cx, north + .45, CBOT_BASE_H - 6.), Vector3((0., 1., 0.)), 2.8, .2, "#f4f1e6", "paint",
                   m.seg(28, 16))
    for ring, height in masses:
        rx = [p[0] for p in ring]
        ry = [p[1] for p in ring]
        floor = CBOT_BASE_H - 1. if ring is tower else 0.
        m.solid((min(rx), min(ry), floor), (max(rx), max(ry), height + .9))
    m.solid((cx - hx, cy - hy, CBOT_TOWER_H), (cx + hx, cy + hy, CBOT_PEAK))
    m.solid((cx - 1.5, cy - 1.5, CBOT_PEAK), (cx + 1.5, cy + 1.5, CBOT_TOP))


BRIDGE_HALF_W, BRIDGE_PIER, BRIDGE_GAP, BRIDGE_DECK, BRIDGE_LOWER = 13.8, 19., 36.3, 8.6, 4.6
BRIDGE_TRUNNION_Y, BRIDGE_TRUNNION_Z, LEAF_LEN, LEAF_TAIL, LEAF_DEPTH = 39.3, 1.6, 39.25, 9., 7.0
BRIDGEHOUSE_AT = (17.85, 43.0)
BRIDGE_STONE, BRIDGE_STONE_DARK, BRIDGE_STEEL, BRIDGE_RAIL = "#cbc3b2", "#a9a090", "#5d6662", "#3e4643"
BRIDGE_ASPHALT, BRIDGE_WALK = "#3b3d40", "#a8a69f"
BRIDGEHOUSE = 5.5
CITY_RIVER_DROP, LEAF_CROWN, SHOULDER_AIR, SPRING_AIR, SHOULDER_SPAN = 6.5, .85, 5.5, .9, .6


def balustrade(m: Model, x: float, y0: float, y1: float, z: float, height: float) -> None:
    length = y1 - y0
    m.box((x - .12, y0, z + height - .14), (x + .12, y1, z + height), BRIDGE_RAIL, "metal")
    if m.far:
        return
    m.box((x - .05, y0, z + .15), (x + .05, y1, z + .25), BRIDGE_RAIL, "metal")
    step = 1.2 if m.hero else 3.
    count = max(1, int(length / step))
    for k in range(count + 1):
        y = y0 + .2 + (length - .4) * k / count
        big = k % 4 == 0
        r = .2 if big else .045
        if big or m.hero:
            m.box((x - r, y - r, z), (x + r, y + r, z + height + (.12 if big else 0.)), BRIDGE_RAIL, "metal")
    if m.hero:
        for k in range(int(length / .16)):
            y = y0 + .08 + k * .16
            upright(m, (x - .02, y - .02, z + .25), (x + .02, y + .02, z + height - .14), BRIDGE_RAIL, "metal")
            if k % 3 == 0:
                upright(m, (x - .03, y - .07, z + height * .55), (x + .03, y + .07, z + height * .62), BRIDGE_RAIL, "metal")


def deck_surface(m: Model, y0: float, y1: float, z: float) -> None:
    road = BRIDGE_HALF_W - 4.4
    m.box((-road, y0, z - .35), (road, y1, z), BRIDGE_ASPHALT, "concrete")
    for sign in (-1, 1):
        x0, x1 = sorted((sign * road, sign * BRIDGE_HALF_W))
        m.box((x0, y0, z - .35), (x1, y1, z + .18), BRIDGE_WALK, "concrete")
    if not m.far:
        for x in (-road / 2, 0., road / 2):
            m.box((x - .07, y0, z), (x + .07, y1, z + .01), "#d8d4c8", "paint")


def rivets(m: Model, x_out: float, x_in: float, sign: float, bottom: Callable[[float], float], top: float,
           color: str) -> None:
    head = shade(color, 1.15)
    v = -LEAF_TAIL + .3
    while v < LEAF_LEN - .2:
        for px in (x_out, x_in):
            for z in (bottom(v) + .18, bottom(v) + .42, top - .18, top - .42):
                upright(m, (px - .03, v * sign - .035, z - .035), (px + .03, v * sign + .035, z + .035), head, "metal")
        v += .42


def river_level() -> float:
    return BRIDGE_DECK - CITY_RIVER_DROP


def leaf_underside(span: float) -> float:
    shoulder_y = SHOULDER_SPAN * BRIDGE_GAP
    crown = BRIDGE_DECK - LEAF_CROWN
    shoulder = river_level() + SHOULDER_AIR
    if span <= shoulder_y:
        return crown - (crown - shoulder) * (span / shoulder_y) ** 2
    spring = river_level() + SPRING_AIR
    t = min(1., (span - shoulder_y) / (BRIDGE_GAP - shoulder_y))
    return spring + (shoulder - spring) * math.sqrt(1. - t * t)


def leaf_stations(m: Model) -> list[float]:
    haunch, crown = (4, 2) if m.far else ((12, 8) if m.hero else (6, 3))
    shoulder_v = BRIDGE_TRUNNION_Y - SHOULDER_SPAN * BRIDGE_GAP
    arc_depth = (1. - SHOULDER_SPAN) * BRIDGE_GAP
    arc = [shoulder_v - arc_depth * math.cos(math.pi / 2 * k / haunch) for k in range(haunch)]
    flat = [shoulder_v + (LEAF_LEN - shoulder_v) * k / crown for k in range(crown + 1)]
    return [-LEAF_TAIL] + arc + flat


def bascule_leaf(m: Model, w: float, d: float, h: float, north: bool = False) -> None:
    sign = -1. if north else 1.

    def y(v: float) -> float:
        return v * sign

    def bottom(v: float) -> float:
        return leaf_underside(BRIDGE_TRUNNION_Y - v) - BRIDGE_TRUNNION_Z

    ys = leaf_stations(m)
    top = LEAF_DEPTH
    for gx, thick, color in ((BRIDGE_HALF_W - .5, .7, BRIDGE_STEEL), (BRIDGE_HALF_W - 4.6, .9, shade(BRIDGE_STEEL, .9))):
        for s2 in (-1, 1):
            x0, x1 = s2 * gx - thick / 2, s2 * gx + thick / 2
            outer = [(x1 if s2 > 0 else x0, y(v), bottom(v)) for v in ys]
            outer_top = [(p[0], p[1], top - .4) for p in outer]
            inner = [(x0 if s2 > 0 else x1, y(v), bottom(v)) for v in ys]
            inner_top = [(p[0], p[1], top - .4) for p in inner]
            flip = (s2 > 0) == north
            strip(m, outer, outer_top, lambda i: (color, "metal"), closed=False, inward=not flip)
            strip(m, inner, inner_top, lambda i: (color, "metal"), closed=False, inward=flip)
            strip(m, outer, inner, lambda i: (shade(color, .8), "metal"), closed=False, inward=flip)
            if m.hero:
                for v in ys[1:-1]:
                    for px in (x1 + .04, x0 - .04):
                        m.box((px - .04, y(v) - .12, bottom(v) + .1), (px + .04, y(v) + .12, top - .5), shade(color, 1.1),
                              "metal")
                rivets(m, x1 + .02, x0 - .02, sign, bottom, top - .4, color)
    deck_surface_leaf(m, y(-1.), y(LEAF_LEN), top)
    cy0, cy1 = sorted((y(-LEAF_TAIL), y(-3.)))
    m.box((-BRIDGE_HALF_W + .8, cy0, 0.), (BRIDGE_HALF_W - .8, cy1, 6.2), "#8d8b85", "concrete")
    for k in range(m.seg(14, 7)):
        v = 1.5 + (LEAF_LEN - 3.) * k / max(1, m.seg(14, 7) - 1)
        yy = y(v)
        m.box((-(BRIDGE_HALF_W - .7), yy - .25, max(top - 1.3, bottom(v) + .05)), (BRIDGE_HALF_W - .7, yy + .25, top - .4),
              shade(BRIDGE_STEEL, .85), "metal")
    for s2 in (-1, 1):
        a, b = sorted((y(-1.), y(LEAF_LEN)))
        balustrade(m, s2 * (BRIDGE_HALF_W - .15), a, b, top + .18, 1.15)
    if m.hero:
        for s2 in (-1, 1):
            for v in (2., LEAF_LEN - 2.):
                m.cylinder((s2 * (BRIDGE_HALF_W - .4), y(v), top + 2.3), "Z", .09, 4.2, BRIDGE_RAIL, "metal", 8)
                m.sphere((s2 * (BRIDGE_HALF_W - .4), y(v), top + 4.6), .32, "#f3ead2", "glow", 10)
    ylo, yhi = sorted((y(-LEAF_TAIL), y(LEAF_LEN)))
    m.solid((-BRIDGE_HALF_W, ylo, 0.), (BRIDGE_HALF_W, yhi, top + 1.33))


def deck_surface_leaf(m: Model, ya: float, yb: float, top: float) -> None:
    y0, y1 = sorted((ya, yb))
    m.box((-BRIDGE_HALF_W + .03, y0, top - .4), (BRIDGE_HALF_W - .03, y1, top - .3), shade(BRIDGE_STEEL, .8), "metal")
    deck_surface(m, y0, y1, top)


def bascule_leaf_north(m: Model, w: float, d: float, h: float) -> None:
    bascule_leaf(m, w, d, h, north=True)


def bascule_bridge(m: Model, w: float, d: float, h: float) -> None:
    for sign in (-1, 1):
        y0, y1 = sorted((sign * BRIDGE_GAP, sign * (BRIDGE_GAP + BRIDGE_PIER)))
        cut0, cut1 = sorted((sign * (BRIDGE_GAP - .04), sign * (BRIDGE_TRUNNION_Y + 1.)))
        if m.hero:
            levels = [0., 1.2] + [1.2 + .55 * k for k in range(1, 14)] + [BRIDGE_DECK - .35]
        else:
            levels = [0., 1.2, BRIDGE_LOWER - .6, BRIDGE_DECK - .5, BRIDGE_DECK - .35]

        def pier_look(e: int, i: int, k: int, levels: list[float] = levels) -> Look:
            z = levels[k]
            if k == 0:
                return BRIDGE_STONE_DARK, "masonry"
            if BRIDGE_LOWER - .6 <= z < BRIDGE_DECK - 1.5 and e % 2 == 1 and i % 3 == 1:
                return "#2a2d30", "paint"
            if m.hero:
                return (BRIDGE_STONE, "masonry") if (i + k) % 2 == 0 else (shade(BRIDGE_STONE, .94), "masonry")
            return BRIDGE_STONE, "masonry"

        banded(m, rect(-BRIDGE_HALF_W, y0, BRIDGE_HALF_W, y1), levels, [], cols=lambda span: max(3, round(span / (1.2 if m.hero else 6.))) if not m.far else 1,
               cell=pier_look)
        far0, far1 = sorted((sign * (BRIDGE_TRUNNION_Y + 1.), sign * (BRIDGE_GAP + BRIDGE_PIER)))
        deck_surface(m, far0, far1, BRIDGE_DECK)
        m.box((-BRIDGE_HALF_W + .05, cut0, BRIDGE_DECK - .9), (BRIDGE_HALF_W - .05, cut1, BRIDGE_DECK - .5), "#4a4c4f", "metal")
        for s2 in (-1, 1):
            balustrade(m, s2 * (BRIDGE_HALF_W - .15), far0, far1, BRIDGE_DECK + .18, 1.15)
            bridgehouse(m, s2 * BRIDGEHOUSE_AT[0], sign * BRIDGEHOUSE_AT[1], sign)
        m.solid((-BRIDGE_HALF_W, y0, 0.), (BRIDGE_HALF_W, y1, BRIDGE_DECK + 1.33))
        for s2 in (-1, 1):
            cx, cy = s2 * BRIDGEHOUSE_AT[0], sign * BRIDGEHOUSE_AT[1]
            m.solid((cx - BRIDGEHOUSE / 2 - .35, cy - BRIDGEHOUSE / 2 - .35, 0.),
                    (cx + BRIDGEHOUSE / 2 + .35, cy + BRIDGEHOUSE / 2 + .35, BRIDGE_DECK + 14.6))


def bridgehouse(m: Model, cx: float, cy: float, river: int) -> None:
    half = BRIDGEHOUSE / 2
    top = BRIDGE_DECK + 12.
    eave = top - .3
    ring = rect(cx - half, cy - half, cx + half, cy + half)
    if m.far:
        m.box((cx - half - .35, cy - half - .35, 0.), (cx + half + .35, cy + half + .35, top), BRIDGE_STONE, "masonry")
        m.box((cx - half + .4, cy - half + .4, top - .1), (cx + half - .4, cy + half - .4, top + 1.6), BRIDGE_STONE, "masonry")
    else:
        levels = [0., BRIDGE_DECK, BRIDGE_DECK + 1.2, top - 2.6, top - 1.6, eave]
        looks = ((BRIDGE_STONE_DARK, "masonry"), (BRIDGE_STONE_DARK, "masonry"), (BRIDGE_STONE, "masonry"),
                 (BRIDGE_STONE_DARK, "masonry"), (BRIDGE_STONE, "masonry"))
        if m.hero:
            courses = [0.] + [.5 * k for k in range(1, int((top - 2.6) / .5))] + [top - 2.6, top - 1.6, eave]
            banded(m, ring, courses, [], cols=lambda span: 18,
                   cell=lambda e, i, k: ("#2f3438", "glass") if e % 2 == 0 and 6 <= i <= 11 and
                   BRIDGE_DECK + 2.5 <= courses[k] < BRIDGE_DECK + 6. else
                   ((BRIDGE_STONE, "masonry") if (i + k) % 2 == 0 else (shade(BRIDGE_STONE, .93), "masonry")))
        else:
            banded(m, ring, levels, looks, cols=lambda span: 3,
                   cell=lambda e, i, k: ("#2f3438", "glass") if k == 2 and i == 1 and e % 2 == 0 else looks[k])
        m.box((cx - half - .35, cy - half - .35, top - .5), (cx + half + .35, cy + half + .35, top), BRIDGE_STONE, "masonry")
        face_y = cy - river * (half + .02)
        m.box((cx - 1.9, min(face_y, face_y - river * .25), BRIDGE_DECK + 2.), (cx + 1.9, max(face_y, face_y - river * .25),
              top - 3.2), "#bdb4a1", "masonry")
        if m.hero:
            for k in range(6):
                fx = cx - 1.5 + .6 * k
                m.box((fx - .22, min(face_y, face_y - river * .5), BRIDGE_DECK + 3. + (k % 2) * .6),
                      (fx + .22, max(face_y, face_y - river * .5), top - 4.2 - (k % 3) * .5), "#b3aa96", "masonry")
        m.box((cx - half + .4, cy - half + .4, top - .1), (cx + half - .4, cy + half - .4, top + 1.6), BRIDGE_STONE, "masonry")
    m.cylinder((cx, cy, top + 2.08), "Z", .5, 1., "#7c8580", "metal", m.seg(10, 6))


L_BAY, L_COL_X, L_BENT_Z, L_GIRDER_Z, L_RAIL_TOP, L_TRACK = 15., 4.0, 4.4, (5.0, 6.55), 6.9, 1.85
L_STEEL, L_STEEL_DARK, L_TIE, L_RAIL, L_COVER = "#3f4a45", "#323b37", "#4a3b2e", "#8d8f8c", "#6b5a45"
L_HALF_W = 4.75


def rivet_line(m: Model, x: float, face: int, y0: float, y1: float, z: float, spacing: float) -> None:
    count = int((y1 - y0) / spacing)
    for k in range(count):
        y = y0 + spacing / 2 + k * spacing
        lo, hi = sorted((x, x + face * .035))
        upright(m, (lo, y - .03, z - .03), (hi, y + .03, z + .03), L_STEEL_DARK, "paint")


def l_column(m: Model, x: float, y: float) -> None:
    hero = m.hero
    if m.far:
        m.box((x - .35, y - .35, 0.), (x + .35, y + .35, L_BENT_Z), L_STEEL, "paint")
        return
    m.box((x - .55, y - .55, 0.), (x + .55, y + .55, .45), L_STEEL_DARK, "paint")
    m.box((x - .32, y - .32, .45), (x + .32, y + .32, L_BENT_Z), L_STEEL, "paint")
    if hero:
        for k in range(int((L_BENT_Z - 1.) / .6)):
            z = .9 + k * .6
            for sx in (-1, 1):
                bar(m, (x + sx * .33, y - .28, z), (x + sx * .33, y + .28, z + .55), (float(sx), 0., 0.), .06, .03,
                    L_STEEL_DARK, "paint")
        for z in (.45, L_BENT_Z - .3):
            m.box((x - .4, y - .4, z), (x + .4, y + .4, z + .12), L_STEEL_DARK, "paint")
    for sx in (-1, 1):
        if x * sx > 0:
            continue
        bar(m, (x, y, L_BENT_Z - 2.2), (x + sx * 1.6, y, L_BENT_Z), (0., 1., 0.), .22, .3, L_STEEL, "paint")


def l_structure(m: Model, y0: float, y1: float, columns: Sequence[float]) -> None:
    length = y1 - y0
    for y in columns:
        for x in (-L_COL_X, L_COL_X):
            l_column(m, x, y)
            m.solid((x - .6, y - .6, 0.), (x + .6, y + .6, L_BENT_Z))
        m.box((-L_HALF_W + .15, y - .35, L_BENT_Z), (L_HALF_W - .15, y + .35, L_GIRDER_Z[0]), L_STEEL, "paint")
        m.solid((-L_HALF_W + .15, y - .35, L_BENT_Z - 2.3), (L_HALF_W - .15, y + .35, L_GIRDER_Z[0]))
    m.solid((-L_HALF_W - .12, y0, L_GIRDER_Z[0]), (L_HALF_W + .12, y1, L_GIRDER_Z[1] + 1.05))
    for track in (-L_TRACK, L_TRACK):
        for gx in (track - .78, track + .78):
            m.box((gx - .12, y0, L_GIRDER_Z[0]), (gx + .12, y1, L_GIRDER_Z[1]), L_STEEL, "paint")
            m.box((gx - .3, y0, L_GIRDER_Z[1] - .06), (gx + .3, y1, L_GIRDER_Z[1]), L_STEEL_DARK, "paint")
            if m.hero:
                count = int(length / .9)
                for k in range(count):
                    yy = y0 + .45 + k * .9
                    for sx in (-1, 1):
                        m.box((gx + sx * .12 - .03, yy - .05, L_GIRDER_Z[0] + .1), (gx + sx * .12 + .03, yy + .05,
                              L_GIRDER_Z[1] - .1), L_STEEL_DARK, "paint")
        spacing = .6 if m.hero else (1.2 if not m.far else 0.)
        if spacing:
            for k in range(int(length / spacing)):
                yy = y0 + spacing / 2 + k * spacing
                m.box((track - 1.3, yy - .1, L_GIRDER_Z[1]), (track + 1.3, yy + .1, L_GIRDER_Z[1] + .18), L_TIE, "wood")
        else:
            m.box((track - 1.3, y0, L_GIRDER_Z[1]), (track + 1.3, y1, L_GIRDER_Z[1] + .14), L_TIE, "wood")
        for rx in (track - .72, track + .72):
            m.box((rx - .04, y0, L_GIRDER_Z[1] + .18), (rx + .04, y1, L_RAIL_TOP), L_RAIL, "metal")
        side = 1. if track > 0 else -1.
        cx = track + side * 1.05
        m.box((cx - .06, y0, L_GIRDER_Z[1] + .25), (cx + .06, y1, L_RAIL_TOP - .02), "#5b5d5b", "metal")
        if not m.far:
            m.box((cx - .2, y0, L_RAIL_TOP + .1), (cx + .2, y1, L_RAIL_TOP + .14), L_COVER, "wood")
            if m.hero:
                for k in range(int(length / 3.)):
                    yy = y0 + 1.5 + k * 3.
                    m.box((cx - .02, yy - .04, L_RAIL_TOP - .02), (cx + .02, yy + .04, L_RAIL_TOP + .1), "#5b5d5b", "metal")
    m.box((-.45, y0, L_GIRDER_Z[1]), (.45, y1, L_GIRDER_Z[1] + .12), "#6d6658", "wood")
    for sx in (-1, 1):
        m.box((sx * L_HALF_W - .12, y0, L_GIRDER_Z[0] + .2), (sx * L_HALF_W + .12, y1, L_GIRDER_Z[1] + .35), L_STEEL,
              "paint")
        m.box((sx * L_HALF_W - .04, y0, L_GIRDER_Z[1] + 1.0), (sx * L_HALF_W + .04, y1, L_GIRDER_Z[1] + 1.05), L_STEEL,
              "paint")
        if not m.far:
            for k in range(int(length / 2.5)):
                yy = y0 + 1.25 + k * 2.5
                m.box((sx * L_HALF_W - .03, yy - .03, L_GIRDER_Z[1] + .35), (sx * L_HALF_W + .03, yy + .03,
                      L_GIRDER_Z[1] + 1.0), L_STEEL, "paint")
        if m.hero:
            for face in (-1, 1):
                fx = sx * L_HALF_W + face * .125
                for z in (L_GIRDER_Z[0] + .32, L_GIRDER_Z[1] + .22):
                    rivet_line(m, fx, face, y0, y1, z, .22)
    if m.hero:
        for track in (-L_TRACK, L_TRACK):
            for gx in (track - .78, track + .78):
                for face in (-1, 1):
                    for z in (L_GIRDER_Z[0] + .12, L_GIRDER_Z[1] - .14):
                        rivet_line(m, gx + face * .125, face, y0, y1, z, .26)
    if m.hero:
        for y in columns:
            for dy in (-L_BAY / 2 + .5, L_BAY / 2 - .5):
                for sx in (-1, 1):
                    bar(m, (sx * L_COL_X, y, L_BENT_Z - 1.), (sx * (L_TRACK + .78), y + dy, L_GIRDER_Z[0]),
                        (float(sx), 0., 0.), .15, .1, L_STEEL_DARK, "paint")


def l_track(m: Model, w: float, d: float, h: float) -> None:
    half = L_BAY
    l_structure(m, -half, half, (-L_BAY / 2, L_BAY / 2))


L_PLATFORM_W, L_PLATFORM_Z, L_CANOPY_Z, L_STATION_LEN, L_STAIR_W = 3.6, 7.9, 10.9, 60., 1.9
L_DECK, L_CANOPY, L_POST, L_HOUSE, L_EDGE = "#7b6f61", "#5b6a62", "#3e4a44", "#8e5a3c", "#d8b23a"


def l_station(m: Model, w: float, d: float, h: float) -> None:
    half = L_STATION_LEN / 2
    columns = [-half + L_BAY / 2 + L_BAY * k for k in range(int(L_STATION_LEN / L_BAY))]
    l_structure(m, -half, half, columns)
    for sx in (-1, 1):
        inner = sx * (L_HALF_W + .15)
        outer = sx * (L_HALF_W + .15 + L_PLATFORM_W)
        x0, x1 = sorted((inner, outer))
        m.box((x0, -half, L_PLATFORM_Z - .35), (x1, half, L_PLATFORM_Z), L_DECK, "wood")
        e0, e1 = sorted((inner, inner + sx * .6))
        m.box((e0, -half, L_PLATFORM_Z), (e1, half, L_PLATFORM_Z + .02), L_EDGE, "paint")
        for y in columns:
            px = sx * (L_HALF_W + L_PLATFORM_W - .4)
            if m.far:
                continue
            m.box((px - .25, y - .25, 0.), (px + .25, y + .25, L_PLATFORM_Z - .35), L_STEEL, "paint")
            a0, a1 = sorted((sx * L_COL_X, px))
            m.box((a0, y - .2, L_PLATFORM_Z - .9), (a1, y + .2, L_PLATFORM_Z - .35), L_STEEL, "paint")
        span = L_STATION_LEN - 8.
        posts = int(span / 5.) + 1
        post_x = sx * (L_HALF_W + .15 + L_PLATFORM_W * .62)
        for k in range(posts):
            y = -span / 2 + span * k / (posts - 1)
            if m.far:
                break
            m.cylinder((post_x, y, (L_PLATFORM_Z + L_CANOPY_Z - .3) / 2), "Z", .11, L_CANOPY_Z - .3 - L_PLATFORM_Z,
                       L_POST, "paint", m.seg(12, 6))
            if m.hero:
                m.cylinder((post_x, y, L_PLATFORM_Z + .25), "Z", .2, .5, L_POST, "paint", 12)
                for side in (-1, 1):
                    bar(m, (post_x, y, L_CANOPY_Z - 1.2), (post_x + side * 1.1, y, L_CANOPY_Z - .35),
                        (0., 1., 0.), .08, .08, L_POST, "paint")
        ridge_x = post_x
        piece = bmesh.new()
        eave_lo = L_CANOPY_Z - .35
        pts = [piece.verts.new(p) for p in (
            (x0 - .05, -span / 2 - 1.5, eave_lo), (x1 + .05, -span / 2 - 1.5, eave_lo),
            (x1 + .05, span / 2 + 1.5, eave_lo), (x0 - .05, span / 2 + 1.5, eave_lo),
            (ridge_x, -span / 2 - 1.5, L_CANOPY_Z + .25), (ridge_x, span / 2 + 1.5, L_CANOPY_Z + .25))]
        piece.faces.new((pts[0], pts[4], pts[5], pts[3]))
        piece.faces.new((pts[4], pts[1], pts[2], pts[5]))
        piece.faces.new((pts[0], pts[1], pts[4]))
        piece.faces.new((pts[2], pts[3], pts[5]))
        m.merge(piece, L_CANOPY, "metal", recalc=False)
        if not m.far:
            m.box((x0 - .05, -span / 2 - 1.5, eave_lo - .25), (x1 + .05, span / 2 + 1.5, eave_lo), shade(L_CANOPY, .85),
                  "metal")
            for k in range(6):
                y = -span / 2 + 2. + k * (span - 4.) / 5
                m.box((post_x - .5, y - .05, eave_lo - .7), (post_x + .5, y + .05, eave_lo - .3), "#e9e4d2", "glow")
        rail_x = sx * (L_HALF_W + .15 + L_PLATFORM_W)
        m.box((rail_x - .04, -half, L_PLATFORM_Z + 1.0), (rail_x + .04, half, L_PLATFORM_Z + 1.08), L_POST, "paint")
        if not m.far:
            for k in range(int(L_STATION_LEN / (1.2 if m.hero else 3.))):
                y = -half + .6 + k * (1.2 if m.hero else 3.)
                m.box((rail_x - .03, y - .03, L_PLATFORM_Z), (rail_x + .03, y + .03, L_PLATFORM_Z + 1.0), L_POST, "paint")
        stair_x0, stair_x1 = sorted((sx * (L_HALF_W + .15 + L_PLATFORM_W), sx * (L_HALF_W + .15 + L_PLATFORM_W + L_STAIR_W)))
        steps = 40 if m.hero else 12
        run = 14.
        y_start = half - 1.
        if m.far:
            xm = (stair_x0 + stair_x1) / 2
            bar(m, (xm, y_start, L_PLATFORM_Z), (xm, y_start - run, 0.), unit((0., -L_PLATFORM_Z, run)), L_STAIR_W, .5,
                L_DECK, "wood")
            steps = 0
        for k in range(steps):
            z = L_PLATFORM_Z * (1 - (k + 1) / steps)
            ya = y_start - run * k / steps
            yb = y_start - run * (k + 1) / steps
            m.box((stair_x0, yb, max(z - .35, 0.)), (stair_x1, ya, z + L_PLATFORM_Z / steps), L_DECK, "wood")
        if not m.far:
            for k in range(3):
                y = y_start - run * (k + .5) / 3
                m.box((stair_x0 + .2, y - .2, 0.), (stair_x0 + .5, y + .2, L_PLATFORM_Z * (1 - (k + .5) / 3)), L_STEEL,
                      "paint")
        m.solid((x0, -half, L_PLATFORM_Z - .9), (x1, half, L_CANOPY_Z + .25))
        m.solid((stair_x0, y_start - run, 0.), (stair_x1, y_start, L_PLATFORM_Z))
    house_x0, house_x1 = L_HALF_W + .15 + .9, L_HALF_W + .15 + L_PLATFORM_W - .2
    hy0, hy1 = -half + 2., -half + 9.
    if m.far:
        m.box((house_x0, hy0, L_PLATFORM_Z), (house_x1, hy1, L_CANOPY_Z - .6), L_HOUSE, "wood")
    else:
        levels = [L_PLATFORM_Z, L_PLATFORM_Z + 1., L_PLATFORM_Z + 2.4, L_CANOPY_Z - .6]
        looks = ((L_HOUSE, "wood"), ("#3c4a52", "glass"), (L_HOUSE, "wood"))
        banded(m, rect(house_x0, hy0, house_x1, hy1), levels, looks, top=("#4e4a44", "concrete"),
               cols=lambda span: max(1, int(span / .9)) if m.hero else max(1, int(span / 2.)),
               cell=lambda e, i, k: (L_HOUSE, "wood") if k == 1 and i % 2 == 1 else looks[k])


STAIR_PLATFORM = 11.24
STAIR_FLIGHTS = 4
STAIR_PER_FLIGHT = 16
STAIR_RISERS = STAIR_FLIGHTS * STAIR_PER_FLIGHT
STAIR_RISER = STAIR_PLATFORM / STAIR_RISERS
STAIR_GOING = .28
STAIR_RUN = (STAIR_PER_FLIGHT - 1) * STAIR_GOING
STAIR_FLIGHT_RISE = STAIR_PER_FLIGHT * STAIR_RISER
STAIR_CLEAR = 1.4
STAIR_MID = .12
STAIR_LANE = STAIR_CLEAR + STAIR_MID
STAIR_LANDING = 1.5
STAIR_POST = .14
STAIR_BASE_PLATE = .24
STAIR_X0 = -STAIR_LANDING
STAIR_X1 = STAIR_RUN + STAIR_LANDING
STAIR_LANE_B = -STAIR_LANE
STAIR_CENTRE = -STAIR_LANE / 2
STAIR_OUT_A = STAIR_CLEAR / 2 + STAIR_POST
STAIR_OUT_B = STAIR_LANE_B - STAIR_CLEAR / 2 - STAIR_POST
STAIR_GIRDER = .45
STAIR_RAIL_H = 1.07
STAIR_FENCE_H = 2.4
STAIR_HOUSE_X = .25
STAIR_HOUSE_H = 2.8
STAIR_EAVE = STAIR_PLATFORM + STAIR_HOUSE_H + .1
STAIR_RIDGE = STAIR_EAVE + .7
STAIR_OVERHANG = .35
STAIR_SIGN_X = STAIR_X0 - .1
STAIR_SIGN_Z = (2.75, 3.45)
STAIR_PANEL_X = (STAIR_X0 + .03, -.03)
STAIR_HIDE = (STAIR_HOUSE_X + .4, 0., STAIR_PLATFORM)
STAIR_HOUSE_LOW = (STAIR_HOUSE_X, STAIR_OUT_A - .02, STAIR_PLATFORM)
STAIR_HOUSE_HIGH = (STAIR_X1 - .02, STAIR_CENTRE + .06, STAIR_PLATFORM + STAIR_HOUSE_H)
STAIR_SIGN_FACE = "#1f2326"
STAIR_LETTER = "#f4f2ea"
STAIR_LAMP = "#e9e4d2"
STAIR_INTERIOR = "#6e5a3e"
STAIR_WINDOW = "#ffd499"
STAIR_NOSING_GLOW = "#a8923a"
STAIR_HOUSING = "#2b302d"
STAIR_MESH = "#4b5651"
STAIR_LINES = ("#62361b", "#009b3a", "#f9461c", "#d59fc0", "#3f2d9f")
STAIR_NAME_LETTERS = (3, 4, 5)


def stair_lane_of(k: int) -> float:
    return 0. if k % 2 == 0 else STAIR_LANE_B


def stair_heading(k: int) -> float:
    return 1. if k % 2 == 0 else -1.


def stair_foot_x(k: int) -> float:
    return 0. if k % 2 == 0 else STAIR_RUN


def stair_level(k: int) -> float:
    return k * STAIR_FLIGHT_RISE


def stair_nosing(k: int, t: float, y: float) -> Vec:
    climb = STAIR_RISER + t * (STAIR_FLIGHT_RISE - STAIR_RISER)
    return stair_foot_x(k) + stair_heading(k) * t * STAIR_RUN, y, stair_level(k) + climb


def stair_landing_x(k: int) -> Flat:
    return (STAIR_RUN, STAIR_X1) if k % 2 == 0 else (STAIR_X0, 0.)


def stair_slope_normal(k: int) -> Vec:
    dx, dz = stair_heading(k) * STAIR_RUN, STAIR_FLIGHT_RISE - STAIR_RISER
    length = math.hypot(dx, dz)
    return dz / length * stair_heading(k), 0., -abs(dx) / length


def stair_lifted(point: Vec, dz: float) -> Vec:
    return point[0], point[1], point[2] + dz


def stair_shifted(point: Vec, direction: Vec, distance: float) -> Vec:
    return point[0] + direction[0] * distance, point[1], point[2] + direction[2] * distance


def stair_span(a: float, b: float) -> Flat:
    lo, hi = sorted((a, b))
    return lo, hi


def stair_lane_edges(k: int) -> Flat:
    y = stair_lane_of(k)
    return y - STAIR_CLEAR / 2, y + STAIR_CLEAR / 2


def stair_tread(m: Model, k: int, j: int) -> None:
    d = stair_heading(k)
    x, top = stair_foot_x(k) + d * j * STAIR_GOING, stair_level(k) + (j + 1) * STAIR_RISER
    y0, y1 = stair_lane_edges(k)
    rx0, rx1 = stair_span(x + d * .012, x + d * .024)
    m.box((rx0, y0, stair_level(k) + j * STAIR_RISER), (rx1, y1, top - .05), L_STEEL_DARK, "paint")
    if not m.hero:
        tx0, tx1 = stair_span(x - d * .03, x + d * STAIR_GOING)
        m.box((tx0, y0, top - .05), (tx1, y1, top), L_DECK, "wood")
        stair_nosing_strip(m, k, x, top, j)
        return
    for p in range(2):
        a = x - d * .03 + d * p * (STAIR_GOING + .03) / 2
        px0, px1 = stair_span(a + d * .004, a + d * ((STAIR_GOING + .03) / 2 - .004))
        m.box((px0, y0, top - .05), (px1, y1, top), shade(L_DECK, 1. - .06 * p), "wood")
    nx0, nx1 = stair_span(x - d * .035, x - d * .025)
    m.box((nx0, y0, top - .055), (nx1, y1, top + .003), L_RAIL, "metal")
    stair_nosing_strip(m, k, x, top, j)


def stair_nosing_strip(m: Model, k: int, x: float, top: float, j: int) -> None:
    if j != 0:
        return
    y0, y1 = stair_lane_edges(k)
    sx0, sx1 = stair_span(x - stair_heading(k) * .03, x + stair_heading(k) * .03)
    m.box((sx0, y0, top), (sx1, y1, top + .004), STAIR_NOSING_GLOW, "glow")


def stair_flight_steps(m: Model, k: int) -> None:
    if m.far:
        y = stair_lane_of(k)
        depth = .18 if k == 0 else .4
        bar(m, stair_nosing(k, 0., y), stair_nosing(k, 1., y), stair_slope_normal(k), STAIR_CLEAR + .2, depth, L_DECK,
            "wood")
        return
    for j in range(STAIR_PER_FLIGHT - 1):
        stair_tread(m, k, j)


def stair_stringer_sides(k: int) -> list[Tuple[float, float]]:
    y0, y1 = stair_lane_edges(k)
    return [(y0, -1.), (y1, 1.)]


def stair_stringers(m: Model, k: int) -> None:
    if m.far:
        return
    out = stair_slope_normal(k)
    for edge, side in stair_stringer_sides(k):
        foot = stair_lifted(stair_nosing(k, .04 if k == 0 else -.03, edge), -.06)
        head = stair_lifted(stair_nosing(k, 1.03, edge), -.06)
        bar(m, foot, head, (0., side, 0.), STAIR_GIRDER, .02, L_STEEL, "paint")
        for offset in (-STAIR_GIRDER / 2 + .015, STAIR_GIRDER / 2 - .015):
            a, b = stair_shifted(foot, out, offset), stair_shifted(head, out, offset)
            bar(m, (a[0], edge, a[2]), (b[0], edge, b[2]), (0., side, 0.), .03, .05, L_STEEL_DARK, "paint")
        if m.hero:
            stair_stringer_rivets(m, foot, head, edge + side * .02, out)


def stair_stringer_rivets(m: Model, foot: Vec, head: Vec, y: float, out: Vec) -> None:
    count = int(math.dist(foot, head) / .16)
    for k in range(count):
        t = (k + .5) / count
        for depth in (-.17, .17):
            cx = foot[0] + (head[0] - foot[0]) * t + out[0] * depth
            cz = foot[2] + (head[2] - foot[2]) * t + out[2] * depth
            m.cylinder((cx, y, cz), "Y", .013, .012, L_STEEL_DARK, "paint", 6)


def stair_flight_guards(m: Model, k: int) -> None:
    for edge, side in stair_stringer_sides(k):
        y = edge + side * .04
        outer = side * (1. if stair_lane_of(k) == 0. else -1.) > 0
        bar(m, stair_lifted(stair_nosing(k, 0., y), STAIR_RAIL_H), stair_lifted(stair_nosing(k, 1., y), STAIR_RAIL_H),
            (0., 0., 1.), .05, .05, L_POST, "paint")
        if m.far:
            continue
        for p in range(4):
            base = stair_nosing(k, (p + .5) / 4, y)
            m.box((base[0] - .03, y - .03, base[2] - .12), (base[0] + .03, y + .03, base[2] + STAIR_RAIL_H), L_POST,
                  "paint")
        stair_sloped_infill(m, k, y, .12 if m.hero and outer else .35)


def stair_sloped_infill(m: Model, k: int, y: float, pitch: float) -> None:
    count = int(STAIR_RUN / pitch)
    for b in range(count):
        base = stair_nosing(k, (b + .5) / count, y)
        m.box((base[0] - .007, y - .007, base[2] - .05), (base[0] + .007, y + .007, base[2] + STAIR_RAIL_H), STAIR_MESH,
              "metal")
    if not m.hero:
        return
    for h in (.25, .5, .75):
        lift = STAIR_RAIL_H * h
        start, end = stair_lifted(stair_nosing(k, 0., y), lift), stair_lifted(stair_nosing(k, 1., y), lift)
        bar(m, start, end, (0., 0., 1.), .012, .012, STAIR_MESH, "metal")


def stair_landing(m: Model, k: int) -> None:
    xa, xb = stair_landing_x(k)
    z = stair_level(k) + STAIR_FLIGHT_RISE
    m.box((xa, STAIR_OUT_B + .02, z - .12), (xb, STAIR_OUT_A - .02, z), L_DECK, "wood")
    if m.far:
        return
    y0, y1 = stair_lane_edges(k)
    riser = stair_foot_x(k) + stair_heading(k) * STAIR_RUN
    rx0, rx1 = stair_span(riser + stair_heading(k) * .012, riser + stair_heading(k) * .024)
    m.box((rx0, y0, z - STAIR_RISER), (rx1, y1, z - .12), L_STEEL_DARK, "paint")
    sx0, sx1 = stair_span(riser - stair_heading(k) * .03, riser + stair_heading(k) * .03)
    m.box((sx0, y0, z), (sx1, y1, z + .004), STAIR_NOSING_GLOW, "glow")


def stair_landing_guard_runs(k: int) -> list[Tuple[Vec, Vec]]:
    xa, xb = stair_landing_x(k)
    z = stair_level(k) + STAIR_FLIGHT_RISE
    end = xb if k % 2 == 0 else xa
    ya, yb = STAIR_OUT_A - STAIR_POST / 2, STAIR_OUT_B + STAIR_POST / 2
    reach = STAIR_HOUSE_X if k == STAIR_FLIGHTS - 1 else xb
    return [((xa, ya, z), (reach, ya, z)), ((xa, yb, z), (xb, yb, z)), ((end, ya, z), (end, yb, z))]


def stair_flat_guard(m: Model, a: Vec, b: Vec) -> None:
    lo = (min(a[0], b[0]) - .025, min(a[1], b[1]) - .025, a[2] + STAIR_RAIL_H - .05)
    hi = (max(a[0], b[0]) + .025, max(a[1], b[1]) + .025, a[2] + STAIR_RAIL_H)
    m.box(lo, hi, L_POST, "paint")
    if m.far:
        return
    length = math.dist(a, b)
    pitch = .12 if m.hero else .35
    count = max(1, int(length / pitch))
    for i in range(count + 1):
        t = i / count
        x, y = a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
        post = i in (0, count)
        thick = .03 if post else .007
        color, part = (L_POST, "paint") if post else (STAIR_MESH, "metal")
        m.box((x - thick, y - thick, a[2]), (x + thick, y + thick, a[2] + STAIR_RAIL_H - .05), color, part)
    if not m.hero:
        return
    for h in (.25, .5, .75):
        z = a[2] + STAIR_RAIL_H * h
        m.box((lo[0] + .013, lo[1] + .013, z - .006), (hi[0] - .013, hi[1] - .013, z + .006), STAIR_MESH, "metal")


def stair_landing_guards(m: Model, k: int) -> None:
    for a, b in stair_landing_guard_runs(k):
        stair_flat_guard(m, a, b)


def stair_columns_at() -> list[Flat]:
    found = [(x, y) for x in (STAIR_X0, 0., STAIR_RUN, STAIR_X1) for y in (STAIR_OUT_A + .02, STAIR_OUT_B - .02)]
    return found + [(STAIR_X0, STAIR_CENTRE), (STAIR_X1, STAIR_CENTRE)]


def stair_column(m: Model, x: float, y: float) -> None:
    top = STAIR_EAVE - .2
    if m.far:
        m.box((x - .1, y - .1, 0.), (x + .1, y + .1, top), L_STEEL, "paint")
        return
    plate = STAIR_BASE_PLATE
    m.box((x - plate, y - plate, 0.), (x + plate, y + plate, .22), L_STEEL_DARK, "paint")
    m.box((x - .1, y - .1, .22), (x + .1, y + .1, top), L_STEEL, "paint")
    if m.hero:
        stair_column_lattice(m, x, y, top)


def stair_column_lattice(m: Model, x: float, y: float, top: float) -> None:
    count = int((top - .8) / .45)
    for k in range(count):
        z = .5 + k * .45
        for sx in (-1., 1.):
            bar(m, (x + sx * .105, y - .08, z), (x + sx * .105, y + .08, z + .4), (sx, 0., 0.), .03, .015,
                L_STEEL_DARK, "paint")
            m.cylinder((x + sx * .105, y, z + .02), "X", .012, .01, L_STEEL_DARK, "paint", 6)


def stair_girts(m: Model) -> None:
    for k in range(STAIR_FLIGHTS):
        z = stair_level(k) + STAIR_FLIGHT_RISE - .12
        for y in (STAIR_OUT_A, STAIR_OUT_B - STAIR_POST):
            m.box((STAIR_X0, y, z - .3), (STAIR_X1, y + STAIR_POST, z), L_STEEL, "paint")
        for x in (STAIR_X0, STAIR_X1):
            m.box((x - .07, STAIR_OUT_B - STAIR_POST, z - .3), (x + .07, STAIR_OUT_A + STAIR_POST, z), L_STEEL, "paint")
        if m.hero:
            stair_girt_rivets(m, z)


def stair_girt_rivets(m: Model, z: float) -> None:
    count = int((STAIR_X1 - STAIR_X0) / .2)
    for i in range(count):
        x = STAIR_X0 + (i + .5) * (STAIR_X1 - STAIR_X0) / count
        for y in (STAIR_OUT_A + STAIR_POST + .006, STAIR_OUT_B - STAIR_POST - .006):
            for dz in (-.24, -.06):
                m.cylinder((x, y, z + dz), "Y", .013, .012, L_STEEL_DARK, "paint", 6)


def stair_brace_bays() -> list[Flat]:
    return [(STAIR_X0 + .1, -.1), (STAIR_RUN + .1, STAIR_X1 - .1)]


def stair_bracing(m: Model) -> None:
    if m.far:
        return
    for storey in range(1, STAIR_FLIGHTS):
        z0, z1 = stair_level(storey) - .12, stair_level(storey + 1) - .42
        for y, out in ((STAIR_OUT_A + STAIR_POST / 2, 1.), (STAIR_OUT_B - STAIR_POST / 2, -1.)):
            for xa, xb in stair_brace_bays():
                stair_cross_brace(m, (xa, y, z0), (xb, y, z1), (0., out, 0.))
        for x, out in ((STAIR_X0, -1.), (STAIR_X1, 1.)):
            a, b = (x, STAIR_OUT_B, z0), (x, STAIR_OUT_A, z1)
            stair_cross_brace(m, a, b, (out, 0., 0.))


def stair_cross_brace(m: Model, low: Vec, high: Vec, out: Vec) -> None:
    across = (high[0], high[1], low[2]), (low[0], low[1], high[2])
    bar(m, low, high, out, .08, .02, L_STEEL_DARK, "paint")
    bar(m, across[0], across[1], out, .08, .02, L_STEEL_DARK, "paint")


def stair_fence_runs() -> list[Tuple[Flat, Flat]]:
    sides = [((STAIR_X0, STAIR_OUT_A), (STAIR_X1, STAIR_OUT_A)), ((STAIR_X0, STAIR_OUT_B), (STAIR_X1, STAIR_OUT_B))]
    ends = [((STAIR_X1, STAIR_OUT_B), (STAIR_X1, STAIR_OUT_A)), ((STAIR_X0, STAIR_OUT_B), (STAIR_X0, STAIR_CENTRE))]
    return sides + ends + [((STAIR_X0, STAIR_CENTRE), (0., STAIR_CENTRE))]


def stair_ground_fence(m: Model) -> None:
    for a, b in stair_fence_runs():
        lo = (min(a[0], b[0]) - .02, min(a[1], b[1]) - .02, STAIR_FENCE_H - .05)
        hi = (max(a[0], b[0]) + .02, max(a[1], b[1]) + .02, STAIR_FENCE_H)
        if m.far:
            continue
        m.box(lo, hi, L_POST, "paint")
        m.box((lo[0], lo[1], .05), (hi[0], hi[1], .1), L_POST, "paint")
        stair_fence_wires(m, a, b)


def stair_fence_wires(m: Model, a: Flat, b: Flat) -> None:
    length = math.dist(a, b)
    count = max(1, int(length / (.1 if m.hero else .3)))
    for i in range(1, count):
        t = i / count
        x, y = a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
        m.box((x - .006, y - .006, .1), (x + .006, y + .006, STAIR_FENCE_H - .05), STAIR_MESH, "metal")
    if not m.hero:
        return
    for i in range(1, int(STAIR_FENCE_H / .1)):
        z = i * .1 + .05
        lo = (min(a[0], b[0]), min(a[1], b[1]))
        hi = (max(a[0], b[0]), max(a[1], b[1]))
        m.box((lo[0] - .005, lo[1] - .005, z - .005), (hi[0] + .005, hi[1] + .005, z + .005), STAIR_MESH, "metal")


def stair_house(m: Model) -> None:
    x0, y1, _ = STAIR_HOUSE_LOW
    x1, y0, top = STAIR_HOUSE_HIGH
    m.box((0., y0, STAIR_PLATFORM - .12), (x1, y1, STAIR_PLATFORM), L_DECK, "wood")
    if m.far:
        m.box((x0, y0, STAIR_PLATFORM), (x1, y1, top), L_HOUSE, "wood")
        for y, face in ((y0, -.02), (y1, .02)):
            lo, hi = sorted((y, y + face))
            m.box((x0 + .3, lo, STAIR_PLATFORM + 1.), (x1 - .3, hi, STAIR_PLATFORM + 2.2), STAIR_WINDOW, "glow")
        return
    door = STAIR_CLEAR / 2 - .1
    for a, b in ((y0, -door), (door, y1)):
        m.box((x0, a, STAIR_PLATFORM), (x0 + .22, b, top), L_HOUSE, "wood")
    m.box((x0, -door, STAIR_PLATFORM + 2.3), (x0 + .22, door, top), L_HOUSE, "wood")
    m.box((x0 - .03, -door - .06, STAIR_PLATFORM + 2.3), (x0 + .01, door + .06, STAIR_PLATFORM + 2.4), L_POST, "paint")
    m.box((x1 - .2, y0, STAIR_PLATFORM), (x1, y1, top), L_HOUSE, "wood")
    for a, b in ((y0, y0 + .2), (y1 - .2, y1)):
        stair_house_side(m, x0 + .22, x1 - .2, a, b)
    m.box((x0 + .6, y0 + .2, STAIR_PLATFORM), (x1 - .2, y1 - .2, top - .05), STAIR_INTERIOR, "glow")


def stair_house_side(m: Model, x0: float, x1: float, y0: float, y1: float) -> None:
    sill, head = STAIR_PLATFORM + 1.0, STAIR_PLATFORM + 2.2
    top = STAIR_PLATFORM + STAIR_HOUSE_H
    m.box((x0, y0, STAIR_PLATFORM), (x1, y1, sill), L_HOUSE, "wood")
    m.box((x0, y0, head), (x1, y1, top), L_HOUSE, "wood")
    panes = 6 if m.hero else 2
    width = (x1 - x0) / panes
    for p in range(panes):
        a = x0 + p * width
        m.box((a, y0, sill), (a + .08, y1, head), L_HOUSE, "wood")
        m.box((a + .08, y0 + .05, sill), (a + width, y1 - .05, head), STAIR_WINDOW, "glow")


def stair_canopy(m: Model) -> None:
    xa, xb = STAIR_X0 - STAIR_OVERHANG, STAIR_X1 + STAIR_OVERHANG
    ya, yb = STAIR_OUT_B - STAIR_OVERHANG, STAIR_OUT_A + STAIR_OVERHANG
    mid = (ya + yb) / 2
    piece = bmesh.new()
    eave = [piece.verts.new((x, y, STAIR_EAVE)) for x, y in ((xa, ya), (xb, ya), (xb, yb), (xa, yb))]
    ridge = [piece.verts.new((xa + 1., mid, STAIR_RIDGE)), piece.verts.new((xb - 1., mid, STAIR_RIDGE))]
    piece.faces.new((eave[0], eave[1], ridge[1], ridge[0]))
    piece.faces.new((eave[2], eave[3], ridge[0], ridge[1]))
    piece.faces.new((eave[3], eave[0], ridge[0]))
    piece.faces.new((eave[1], eave[2], ridge[1]))
    m.merge(piece, L_CANOPY, "metal", recalc=False)
    m.box((xa, ya, STAIR_EAVE - .22), (xb, yb, STAIR_EAVE), shade(L_CANOPY, .85), "metal")
    stair_lamps(m)
    if m.hero:
        stair_rafters(m, xa, xb, ya, yb)


def stair_lamp_spots() -> list[Vec]:
    under = .12
    far_end, entry_end = stair_turn_x(0), STAIR_X0 / 2
    landings = [(far_end, STAIR_CENTRE, stair_level(1) - under), (entry_end, 0., stair_level(2) - under),
                (far_end, STAIR_CENTRE, stair_level(3) - under), (entry_end, STAIR_CENTRE, STAIR_PLATFORM - under),
                (far_end, 0., STAIR_PLATFORM - under)]
    return landings + [(entry_end, STAIR_CENTRE, STAIR_EAVE - .22), (STAIR_RUN / 2, STAIR_LANE_B, STAIR_EAVE - .22)]


def stair_lamp(m: Model, spot: Vec) -> None:
    x, y, z = spot
    m.box((x - .27, y - .13, z - .13), (x + .27, y + .13, z - .1), STAIR_LAMP, "glow")
    if m.far:
        return
    m.box((x - .32, y - .18, z - .1), (x + .32, y + .18, z), STAIR_HOUSING, "paint")


def stair_lamps(m: Model) -> None:
    for spot in stair_lamp_spots():
        stair_lamp(m, spot)


def stair_rafters(m: Model, xa: float, xb: float, ya: float, yb: float) -> None:
    count = int((xb - xa) / .45)
    for k in range(count):
        x = xa + .225 + k * .45
        m.box((x - .03, ya + .05, STAIR_EAVE - .34), (x + .03, yb - .05, STAIR_EAVE - .22), L_POST, "paint")


def stair_sign(m: Model) -> None:
    y0, y1 = STAIR_CENTRE + .1, STAIR_OUT_A - .05
    lo_z, hi_z = STAIR_SIGN_Z
    m.box((STAIR_SIGN_X - .06, y0, lo_z), (STAIR_SIGN_X + .06, y1, hi_z), STAIR_SIGN_FACE, "paint")
    for y in (y0 + .1, y1 - .1):
        m.box((STAIR_SIGN_X + .06, y - .03, hi_z - .2), (STAIR_X0 - .1 + .2, y + .03, hi_z - .1), L_POST, "paint")
    stair_sign_face(m, "x", (STAIR_SIGN_X - .072, STAIR_SIGN_X - .06), (y0 + y1) / 2)
    for inner, outward in ((STAIR_OUT_A + .15, 1.), (STAIR_OUT_B - .15, -1.)):
        stair_side_panel(m, inner, outward)


def stair_side_panel(m: Model, inner: float, outward: float) -> None:
    x0, x1 = STAIR_PANEL_X
    lo_z, hi_z = STAIR_SIGN_Z
    back = inner + outward * .06
    m.box((x0, min(inner, back), lo_z), (x1, max(inner, back), hi_z), STAIR_SIGN_FACE, "paint")
    face = back + outward * .012
    stair_sign_face(m, "y", (min(back, face), max(back, face)), (x0 + x1) / 2)
    if m.far:
        return
    column_face = inner - outward * .04
    for x in (STAIR_X0, 0.):
        m.box((x - .04, min(inner, column_face), lo_z + .15), (x + .04, max(inner, column_face), hi_z - .15), L_POST,
              "paint")


def stair_face_box(m: Model, axis: str, depth: Flat, u: Flat, v: Flat, color: str) -> None:
    if axis == "x":
        m.box((depth[0], u[0], v[0]), (depth[1], u[1], v[1]), color, "glow")
        return
    m.box((u[0], depth[0], v[0]), (u[1], depth[1], v[1]), color, "glow")


def stair_sign_face(m: Model, axis: str, depth: Flat, centre: float) -> None:
    stair_lettering(m, axis, depth, centre)
    stair_line_band(m, axis, depth, centre)


def stair_lettering(m: Model, axis: str, depth: Flat, centre: float) -> None:
    rows = (STAIR_SIGN_Z[1] - .32, STAIR_SIGN_Z[1] - .1)
    if m.far:
        stair_face_box(m, axis, depth, (centre - .6, centre + .6), rows, STAIR_LETTER)
        return
    pitch = .1
    u = centre - (sum(STAIR_NAME_LETTERS) + len(STAIR_NAME_LETTERS) - 1) * pitch / 2
    for count in STAIR_NAME_LETTERS:
        for _ in range(count):
            stair_face_box(m, axis, depth, (u + .012, u + pitch - .012), rows, STAIR_LETTER)
            u += pitch
        u += pitch


def stair_line_band(m: Model, axis: str, depth: Flat, centre: float) -> None:
    if m.far:
        return
    chip = .24
    start = centre - chip * len(STAIR_LINES) / 2
    band = (STAIR_SIGN_Z[0] + .1, STAIR_SIGN_Z[0] + .22)
    for k, color in enumerate(STAIR_LINES):
        u = start + k * chip
        stair_face_box(m, axis, depth, (u + .015, u + chip - .015), band, color)


def stair_head(m: Model, w: float, d: float, h: float) -> None:
    for k in range(STAIR_FLIGHTS):
        stair_flight_steps(m, k)
        stair_stringers(m, k)
        stair_flight_guards(m, k)
        stair_landing(m, k)
        stair_landing_guards(m, k)
    for x, y in stair_columns_at():
        stair_column(m, x, y)
    stair_girts(m)
    stair_bracing(m)
    stair_ground_fence(m)
    stair_house(m)
    stair_canopy(m)
    stair_sign(m)
    m.solid((STAIR_X0 - .3, STAIR_OUT_B - .3, 0.), (STAIR_X1 + .3, STAIR_OUT_A + .3, STAIR_RIDGE))


def stair_three(point: Vec) -> str:
    return f"{point[0]:.3f},{point[2]:.3f},{-point[1] + 0.:.3f}"


def stair_turn_x(k: int) -> float:
    xa, xb = stair_landing_x(k)
    return (xa + xb) / 2


def stair_walk_points() -> list[Vec]:
    points: list[Vec] = [(STAIR_X0, 0., 0.)]
    for k in range(STAIR_FLIGHTS):
        y, z = stair_lane_of(k), stair_level(k)
        top = stair_foot_x(k) + stair_heading(k) * STAIR_RUN
        nxt = stair_lane_of(k + 1) if k < STAIR_FLIGHTS - 1 else 0.
        landing = z + STAIR_FLIGHT_RISE
        points += [(stair_foot_x(k), y, z), (top, y, landing), (stair_turn_x(k), y, landing),
                   (stair_turn_x(k), nxt, landing)]
    return points + [(STAIR_HOUSE_X, 0., STAIR_PLATFORM), STAIR_HIDE]


def stair_footprint() -> str:
    plate = STAIR_BASE_PLATE
    x0, x1 = STAIR_X0 - plate, STAIR_X1 + plate
    z0, z1 = -(STAIR_OUT_A + .02 + plate), -(STAIR_OUT_B - .02 - plate)
    return f"{x0:.2f},{z0:.2f},{x1:.2f},{z1:.2f}"


def stair_source() -> Source:
    return {"origin": "stair foot: centre of the first riser's front edge, on the sidewalk",
            "climb": "+x",
            "entry": stair_three((STAIR_X0, 0., 0.)),
            "walk_line": tuple(stair_three(p) for p in stair_walk_points()),
            "rise": f"{STAIR_RISER:.4f}",
            "going": f"{STAIR_GOING:.3f}",
            "risers": str(STAIR_RISERS),
            "flights": str(STAIR_FLIGHTS),
            "platform": f"{STAIR_PLATFORM:.3f}",
            "clear_width": f"{STAIR_CLEAR:.2f}",
            "hide": stair_three(STAIR_HIDE),
            "house": f"{stair_three(STAIR_HOUSE_LOW)},{stair_three(STAIR_HOUSE_HIGH)}",
            "footprint": stair_footprint(),
            "open_side": "-x",
            "opening": f"{-(STAIR_OUT_A + .02 - STAIR_BASE_PLATE):.3f},{-(STAIR_CENTRE + STAIR_BASE_PLATE):.3f}"}


STAIR_SIZE = (STAIR_X1 - STAIR_X0 + 2 * STAIR_OVERHANG, STAIR_OUT_A - STAIR_OUT_B + 2 * STAIR_OVERHANG, STAIR_RIDGE)


CAR_HALF_L, CAR_HALF_W, CAR_ROOF, CAR_FLOOR, CAR_END, CAR_TOP = 7.2, 1.32, 3.42, 1.0, 7.315, 3.66
CAR_STEEL, CAR_DOOR, CAR_ROOF_TONE, CAR_UNDER, CAR_WINDOW = "#b9bdc0", "#8f9599", "#8f9498", "#2a2e32", "#1c242b"
CAR_DOORS = (-3.65, 3.65)
CAR_WINDOWS = (-6.3, -5.0, -1.95, 0., 1.95, 5.0, 6.3)
CAR_BAND = (1.9, 2.7)


def car_profile(hero: bool) -> list[Flat]:
    corner = [(1.32, 2.86), (1.27, 3.04), (1.17, 3.19), (1.0, 3.3), (.72, 3.38), (.38, 3.415)] if hero else \
        [(1.32, 2.86), (1.18, 3.2), (.7, 3.39)]
    right = [(1.22, CAR_FLOOR), (1.3, 1.2), (1.32, 1.4), (1.32, CAR_BAND[0]), (1.32, CAR_BAND[1])] + corner
    left = [(-x, z) for x, z in reversed(right)]
    return right + [(0., CAR_ROOF)] + left


def car_feature(y: float, z0: float, z1: float) -> Optional[str]:
    for centre in CAR_DOORS:
        if abs(y - centre) < .685:
            if CAR_BAND[0] <= z0 and z1 <= CAR_BAND[1]:
                return "door_glass"
            if z1 <= 2.87 and z0 >= 1.2:
                return "door"
    if CAR_BAND[0] <= z0 and z1 <= CAR_BAND[1]:
        for centre in CAR_WINDOWS:
            width = 1.05 if abs(centre) > 4 else 1.55
            if abs(y - centre) < width / 2:
                return "window"
    return None


def car_slices(hero: bool) -> list[float]:
    marks = {-CAR_HALF_L, CAR_HALF_L}
    for centre in CAR_DOORS:
        marks.update((centre - .685, centre + .685))
    for centre in CAR_WINDOWS:
        width = 1.05 if abs(centre) > 4 else 1.55
        marks.update((centre - width / 2, centre + width / 2))
    if hero:
        step = .05
        marks.update(-CAR_HALF_L + step * k for k in range(int(2 * CAR_HALF_L / step)))
    return sorted(marks)


def sweep(m: Model, ring: Sequence[Flat], ys: Sequence[float], axis_z: float,
          look: Callable[[int, int], Look]) -> None:
    piece = bmesh.new()
    rows = [[piece.verts.new((x, y, z)) for x, z in ring] for y in ys]
    alt: dict[bmesh.types.BMFace, Look] = {}
    count = len(ring)
    for k in range(len(ys) - 1):
        for i in range(count):
            j = (i + 1) % count
            a, b = ring[i], ring[j]
            mx, mz = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
            tx, tz = b[0] - a[0], b[1] - a[1]
            outward = (tz * mx - tx * (mz - axis_z))
            quad = (rows[k][i], rows[k][j], rows[k + 1][j], rows[k + 1][i])
            alt[piece.faces.new(quad if outward < 0 else quad[::-1])] = look(i, k)
    for y, row, flip in ((ys[0], rows[0], True), (ys[-1], rows[-1], False)):
        face = piece.faces.new(row)
        face.normal_update()
        if (face.normal.y < 0) != flip:
            face.normal_flip()
        alt[face] = (CAR_STEEL, "metal")
    m.merge(piece, CAR_STEEL, "metal", alt=alt, recalc=False)


def car_body(m: Model) -> None:
    ring = car_profile(m.hero)
    ys = car_slices(m.hero) if not m.far else [-CAR_HALF_L, CAR_HALF_L]

    def look(i: int, k: int) -> Look:
        a, b = ring[i], ring[(i + 1) % len(ring)]
        z0, z1 = sorted((a[1], b[1]))
        if z1 - z0 < 1e-6 and a[1] >= CAR_ROOF - .1:
            return CAR_ROOF_TONE, "paint"
        if min(a[1], b[1]) >= 3.15:
            return CAR_ROOF_TONE, "paint"
        if m.far:
            if CAR_BAND[0] <= z0 and z1 <= CAR_BAND[1]:
                return CAR_WINDOW, "glass"
            return CAR_STEEL, "metal"
        if abs(a[0]) < 1.2 and abs(b[0]) < 1.2 and z1 <= CAR_FLOOR + 1e-6:
            return CAR_UNDER, "paint"
        kind = car_feature((ys[k] + ys[k + 1]) / 2, z0, z1)
        if kind in ("window", "door_glass"):
            return CAR_WINDOW, "glass"
        if kind == "door":
            return CAR_DOOR, "metal"
        return CAR_STEEL, "metal"

    sweep(m, ring, ys, 2.3, look)


def car_ends(m: Model) -> None:
    for sy in (-1, 1):
        face = sy * CAR_HALF_L
        out = sy * .03

        def slab(x0: float, x1: float, z0: float, z1: float, color: str, part: str, depth: float = .03) -> None:
            y0, y1 = sorted((face, face + sy * depth))
            upright(m, (x0, y0, z0), (x1, y1, z1), color, part)

        slab(-1.05, 1.05, 1.95, 2.92, "#14191d", "glass")
        if m.far:
            continue
        slab(-.62, .62, 2.97, 3.17, "#e9a23b", "glow", .04)
        for x in (-.85, .85):
            slab(x - .14, x + .14, 1.48, 1.66, "#fff4d8", "glow", .04)
            slab(x - .14, x + .14, 1.3, 1.42, "#c8362b", "glow", .04)
        slab(-.36, .36, 1.12, 1.95, "#3b4248", "metal", .05)
        y0, y1 = sorted((face, sy * CAR_END))
        m.box((-.16, y0, .74), (.16, y1, .96), "#2b2f33", "metal")
        m.box((-1.1, min(face, face + out), CAR_FLOOR - .1), (1.1, max(face, face + out), CAR_FLOOR + .1), "#555b60",
              "metal")
        if m.hero:
            for x in (-.5, .5):
                bar(m, (x - .3, face + sy * .04, 2.86), (x + .3, face + sy * .04, 2.3), (0., float(sy), 0.), .035, .02,
                    "#101316", "paint")
            for k in range(6):
                z = 1.2 + k * .12
                m.box((-.34, min(face, face + sy * .06), z), (.34, max(face, face + sy * .06), z + .05), "#4a5157",
                      "metal")


def car_truck(m: Model, cy: float) -> None:
    if m.far:
        m.box((-1.0, cy - 1.3, 0.), (1.0, cy + 1.3, CAR_FLOOR - .15), CAR_UNDER, "paint")
        return
    m.box((-.98, cy - 1.25, .42), (.98, cy + 1.25, .78), "#262a2e", "paint")
    m.box((-.2, cy - .4, .78), (.2, cy + .4, CAR_FLOOR - .14), "#2f3439", "paint")
    segs = m.seg(64, 14)
    for wy in (cy - .95, cy + .95):
        m.cylinder((0., wy, .375), "X", .075, 1.62, "#3d4247", "metal", m.seg(16, 6))
        for sx in (-1, 1):
            m.cylinder((sx * .72, wy, .375), "X", .355, .13, "#4b5055", "metal", segs)
            if m.hero:
                m.cylinder((sx * .64, wy, .375), "X", .375, .03, "#3a3e42", "metal", segs)
                m.cylinder((sx * .79, wy, .375), "X", .12, .04, "#7b8186", "metal", 24)
                m.box((sx * .92 - .1, wy - .16, .26), (sx * .92 + .1, wy + .16, .5), "#33383c", "paint")
                for k in range(7):
                    m.cylinder((sx * .92, wy + (.3 if wy > cy else -.3), .52 + k * .04), "Z", .1, .022, "#55595d",
                               "metal", 16)
    for sx in (-1, 1):
        m.box((sx * 1.02 - .08, cy - .3, .12), (sx * 1.02 + .08, cy + .3, .2), "#3a2f26", "paint")
        if m.hero:
            m.box((sx * .98 - .05, cy - .05, .2), (sx * .98 + .05, cy + .05, .42), "#2d3236", "paint")
            m.cylinder((sx * .9, cy, .6), "Y", .12, 1.9, "#2f3337", "paint", 16)


def car_under(m: Model) -> None:
    if m.far:
        m.box((-1.15, -6.3, CAR_FLOOR - .3), (1.15, 6.3, CAR_FLOOR), CAR_UNDER, "paint")
        return
    m.box((-1.18, -6.9, CAR_FLOOR - .16), (1.18, 6.9, CAR_FLOOR), CAR_UNDER, "paint")
    boxes = ((-3.2, -1.7, .9), (-1.4, .2, .75), (.5, 2.1, .95), (2.4, 3.3, .7))
    for y0, y1, x in boxes:
        m.box((-x, y0, .48), (x, y1, CAR_FLOOR - .16), "#30353a", "paint")
    if m.hero:
        for x in (-.95, -.75, .75, .95):
            m.cylinder((x, 0., CAR_FLOOR - .24), "Y", .035, 12.8, "#43484d", "metal", 12)
        for y0, y1, x in boxes:
            for k in range(int((y1 - y0) / .12)):
                y = y0 + .06 + k * .12
                m.box((x, y - .02, .55), (x + .02, y + .02, CAR_FLOOR - .22), "#25292d", "paint")
                m.box((-x - .02, y - .02, .55), (-x, y + .02, CAR_FLOOR - .22), "#25292d", "paint")


def car_roof(m: Model) -> None:
    for cy in (-4.4, 4.4):
        if m.far:
            m.box((-.8, cy - 1.3, CAR_ROOF - .12), (.8, cy + 1.3, CAR_TOP), "#a2a7ab", "metal")
            continue
        m.box((-.82, cy - 1.35, CAR_ROOF - .12), (.82, cy + 1.35, CAR_TOP - .04), "#a2a7ab", "metal")
        if m.hero:
            for k in range(36):
                y = cy - 1.26 + k * .072
                m.box((-.7, y - .012, CAR_TOP - .04), (-.05, y + .012, CAR_TOP), "#6e7377", "metal")
                m.box((.05, y - .012, CAR_TOP - .04), (.7, y + .012, CAR_TOP), "#6e7377", "metal")
        else:
            m.box((-.7, cy - 1.26, CAR_TOP - .04), (.7, cy + 1.26, CAR_TOP), "#6e7377", "metal")
    if m.hero:
        for sx in (-1, 1):
            rivet_line(m, sx * 1.32, sx, -CAR_HALF_L + .1, CAR_HALF_L - .1, 2.8, .1)
            rivet_line(m, sx * 1.32, sx, -CAR_HALF_L + .1, CAR_HALF_L - .1, 1.45, .1)


def car_sides(m: Model) -> None:
    if not m.hero:
        return
    for sx in (-1, 1):
        x0, x1 = sorted((sx * CAR_HALF_W, sx * (CAR_HALF_W + .025)))
        for centre in CAR_WINDOWS:
            width = 1.05 if abs(centre) > 4 else 1.55
            y0, y1 = centre - width / 2, centre + width / 2
            for lo, hi in (((y0 - .04, CAR_BAND[0] - .04), (y1 + .04, CAR_BAND[0])),
                           ((y0 - .04, CAR_BAND[1]), (y1 + .04, CAR_BAND[1] + .04)),
                           ((y0 - .04, CAR_BAND[0]), (y0, CAR_BAND[1])), ((y1, CAR_BAND[0]), (y1 + .04, CAR_BAND[1]))):
                upright(m, (x0, lo[0], lo[1]), (x1, hi[0], hi[1]), "#20262b", "rubber")
        for centre in CAR_DOORS:
            upright(m, (x0, centre - .012, 1.2), (x1, centre + .012, 2.86), "#15191c", "rubber")
            for edge in (centre - .685, centre + .685):
                upright(m, (x0, edge - .02, 1.2), (x1, edge + .02, 2.86), "#5d6368", "metal")
            upright(m, (x0, centre - .7, 2.84), (x1, centre + .7, 2.9), "#5d6368", "metal")
            upright(m, (min(sx * 1.0, sx * 1.3), centre - .69, .98), (max(sx * 1.0, sx * 1.3), centre + .69, 1.02),
                    "#4d5358", "metal")
        for k in range(int(2 * CAR_HALF_L / .16)):
            y = -CAR_HALF_L + .25 + k * .16
            if any(abs(y - c) < .75 for c in CAR_DOORS) or y > CAR_HALF_L - .25:
                continue
            upright(m, (x0, y - .02, 1.42), (x1, y + .02, CAR_BAND[0] - .08), "#a6aaad", "metal")


def l_car(m: Model, w: float, d: float, h: float) -> None:
    car_body(m)
    car_ends(m)
    for cy in (-5.05, 5.05):
        car_truck(m, cy)
    car_under(m)
    car_roof(m)
    car_sides(m)
    m.solid((-CAR_HALF_W, -CAR_HALF_L, CAR_FLOOR), (CAR_HALF_W, CAR_HALF_L, CAR_TOP))
    m.solid((-1.18, -CAR_END, 0.), (1.18, CAR_END, CAR_FLOOR))


CW_HUB, CW_RIM, CW_RIM_X, CW_TUBE, CW_GONDOLAS, CW_PIVOT = 31.3, 28.0, 1.5, .26, 42, 28.0
CW_LEG_TOP_X, CW_LEG_BASE_X, CW_LEG_BASE_Y, CW_FLANGE_X, CW_FLANGE_R = 2.9, 3.4, 14.5, 2.0, 1.9
CW_WHITE, CW_STEEL, CW_CABLE, CW_DECK = "#e9ecee", "#c9ced2", "#8f969b", "#8d8a84"


def scaled3(a: Vec, k: float) -> Vec:
    return a[0] * k, a[1] * k, a[2] * k


def tube(m: Model, p: Vec, q: Vec, radius: float, color: str, part: str, segments: int) -> None:
    axis = sub(q, p)
    length = math.sqrt(axis[0] ** 2 + axis[1] ** 2 + axis[2] ** 2)
    m.cylinder(lerp3(p, q, .5), Vector3(axis), radius, length, color, part, segments)


def hoop(m: Model, x0: float, radius: float, thick: float, sides: int, segments: int, color: str, part: str,
         z0: float = 0.) -> None:
    piece = bmesh.new()
    rings = []
    for k in range(segments):
        theta = math.tau * k / segments
        n = (0., math.cos(theta), math.sin(theta))
        centre = (x0, radius * n[1], z0 + radius * n[2])
        rings.append([piece.verts.new((centre[0] + thick * math.sin(math.tau * j / sides + math.pi / sides),
                                       centre[1] + thick * math.cos(math.tau * j / sides + math.pi / sides) * n[1],
                                       centre[2] + thick * math.cos(math.tau * j / sides + math.pi / sides) * n[2]))
                      for j in range(sides)])
    for k in range(segments):
        a, b = rings[k], rings[(k + 1) % segments]
        for j in range(sides):
            i = (j + 1) % sides
            face = piece.faces.new((a[j], b[j], b[i], a[i]))
            face.normal_update()
            mid = face.calc_center_median()
            theta = math.tau * (k + .5) / segments
            centre = Vector3((x0, radius * math.cos(theta), z0 + radius * math.sin(theta)))
            if face.normal.dot(mid - centre) < 0:
                face.normal_flip()
    m.merge(piece, color, part, recalc=False)


def wheel_angle(k: int) -> float:
    return math.tau * k / CW_GONDOLAS - math.pi / 2


def centennial_wheel(m: Model, w: float, d: float, h: float) -> None:
    sides = 12 if m.hero else (4 if not m.far else 4)
    segments = 168 if m.hero else (84 if not m.far else 28)
    for sx in (-1, 1):
        hoop(m, sx * CW_RIM_X, CW_RIM, CW_TUBE, sides, segments, CW_WHITE, "paint")
        if not m.far:
            hoop(m, sx * CW_RIM_X, CW_RIM - 1.1, CW_TUBE * .7, sides if m.hero else 3,
                 segments if m.hero else CW_GONDOLAS, CW_WHITE, "paint")
    count = CW_GONDOLAS if not m.far else 14
    for k in range(count):
        theta = math.tau * k / count - math.pi / 2
        c, s_ = math.cos(theta), math.sin(theta)
        y, z = CW_RIM * c, CW_RIM * s_
        if not m.far:
            m.cylinder((0., y, z), "X", CW_TUBE * .8, 2 * CW_RIM_X, CW_STEEL, "paint", m.seg(12, 3))
            for sx in (-1, 1):
                tube(m, (sx * CW_RIM_X, y, z), (sx * CW_RIM_X, (CW_RIM - 1.1) * c, (CW_RIM - 1.1) * s_),
                     CW_TUBE * .6, CW_WHITE, "paint", m.seg(10, 3))
        for sx in (-1, 1):
            lean = sx * (1 if k % 2 == 0 else -1) * math.radians(7.5)
            hub = (sx * CW_FLANGE_X, CW_FLANGE_R * math.cos(theta + lean), CW_FLANGE_R * math.sin(theta + lean))
            rim = (sx * CW_RIM_X, (CW_RIM - 1.1) * c, (CW_RIM - 1.1) * s_)
            tube(m, hub, rim, .045 if not m.far else .12, CW_CABLE, "metal", 3 if m.far else m.seg(6, 3))
    m.cylinder((0., 0., 0.), "X", 1.55, 2 * (CW_FLANGE_X - .15), CW_STEEL, "metal", m.seg(48, 12))
    for sx in (-1, 1):
        m.cylinder((sx * CW_FLANGE_X, 0., 0.), "X", CW_FLANGE_R + .25, .24, CW_WHITE, "paint", m.seg(48, 12))
        if m.hero:
            for k in range(CW_GONDOLAS):
                theta = wheel_angle(k)
                m.cylinder((sx * (CW_FLANGE_X + .13), (CW_FLANGE_R + .05) * math.cos(theta),
                            (CW_FLANGE_R + .05) * math.sin(theta)), "X", .07, .06, "#7d8388", "metal", 8)
            hoop(m, sx * (CW_RIM_X + CW_TUBE + .02), CW_RIM, .05, 4, 336, "#f3f0e2", "glow")
    if m.hero:
        for k in range(CW_GONDOLAS):
            theta = wheel_angle(k)
            y, z = CW_PIVOT * math.cos(theta), CW_PIVOT * math.sin(theta)
            for sx in (-1, 1):
                m.box((sx * 1.18 - .08, y - .22, z - .22), (sx * 1.18 + .08, y + .22, z + .22), "#9aa1a6", "metal")
            for j in range(4):
                theta2 = theta + math.tau / CW_GONDOLAS * (j + 1) / 5
                y2, z2 = (CW_RIM - .55) * math.cos(theta2), (CW_RIM - .55) * math.sin(theta2)
                tube(m, (-CW_RIM_X, y2, z2), (CW_RIM_X, y2, z2), .07, CW_STEEL, "paint", 8)


def gondola(m: Model, w: float, d: float, h: float) -> None:
    hero = m.hero
    m.cylinder((0., 0., 0.), "X", .13, 2.3, "#7d8388", "metal", m.seg(24, 6))
    for sx in (-1, 1):
        bar(m, (sx * .98, 0., -.05), (sx * .98, 0., -.62), (float(sx), 0., 0.), .3, .1, CW_STEEL, "paint")
    profile = [(-1.22, -2.95), (1.22, -2.95), (1.3, -2.75), (1.3, -.85), (1.12, -.62), (-1.12, -.62), (-1.3, -.85),
               (-1.3, -2.75)]
    if hero:
        profile = [(-1.18, -2.98), (1.18, -2.98), (1.26, -2.92), (1.3, -2.78), (1.3, -.86), (1.25, -.72), (1.12, -.62),
                   (-1.12, -.62), (-1.25, -.72), (-1.3, -.86), (-1.3, -2.78), (-1.26, -2.92)]
    xs = [-1.05, 1.05] if not hero else [-1.05 + 2.1 * k / 30 for k in range(31)]
    piece = bmesh.new()
    rows = [[piece.verts.new((x, y, z)) for y, z in profile] for x in xs]
    alt: dict[bmesh.types.BMFace, Look] = {}
    count = len(profile)
    for k in range(len(xs) - 1):
        for i in range(count):
            j = (i + 1) % count
            a, b = profile[i], profile[j]
            face = piece.faces.new((rows[k][i], rows[k][j], rows[k + 1][j], rows[k + 1][i]))
            face.normal_update()
            mid = face.calc_center_median()
            if face.normal.dot(mid - Vector3((mid.x, 0., -1.8))) < 0:
                face.normal_flip()
            glass = -2.55 <= min(a[1], b[1]) and max(a[1], b[1]) <= -.85 and abs(a[0]) > 1.2 and abs(b[0]) > 1.2
            roof = min(a[1], b[1]) >= -.9
            alt[face] = ("#2b3a46", "glass") if glass else (("#d9dde0", "paint") if roof else (CW_WHITE, "paint"))
    for x, row in ((xs[0], rows[0]), (xs[-1], rows[-1])):
        face = piece.faces.new(row)
        face.normal_update()
        if (face.normal.x < 0) != (x < 0):
            face.normal_flip()
        alt[face] = (CW_WHITE, "paint")
    m.merge(piece, CW_WHITE, "paint", alt=alt, recalc=False)
    for sx in (-1, 1):
        x0, x1 = sorted((sx * 1.05, sx * 1.08))
        upright(m, (x0, -.95, -2.5), (x1, .95, -1.0), "#2b3a46", "glass")
    if hero:
        for sy in (-1, 1):
            for k in range(7):
                x = -.9 + .3 * k
                y0, y1 = sorted((sy * 1.3, sy * 1.33))
                upright(m, (x - .02, y0, -2.55), (x + .02, y1, -.85), "#9aa0a5", "metal")
            y0, y1 = sorted((sy * 1.3, sy * 1.34))
            upright(m, (-1.05, y0, -2.62), (1.05, y1, -2.55), "#9aa0a5", "metal")
            upright(m, (-1.05, y0, -.87), (1.05, y1, -.8), "#9aa0a5", "metal")
        for sx in (-1, 1):
            m.cylinder((sx * .98, 0., -.05), "X", .2, .12, "#5d6368", "metal", 24)
            for k in range(16):
                bolt_angle = math.tau * k / 16
                m.cylinder((sx * 1.05, .15 * math.cos(bolt_angle), -.05 + .15 * math.sin(bolt_angle)), "X", .02, .03,
                           "#3f4448", "metal", 6)
        for x in (-.6, 0., .6):
            m.box((x - .2, -.3, -.6), (x + .2, .3, -.48), "#b8bdc1", "metal")


def wheel_stand(m: Model, w: float, d: float, h: float) -> None:
    legs = []
    for sx in (-1, 1):
        top = (sx * CW_LEG_TOP_X, 0., CW_HUB)
        for sy in (-1, 1):
            legs.append(((sx * CW_LEG_BASE_X, sy * CW_LEG_BASE_Y, .6), top))
    segs = m.seg(32, 10)
    for base, top in legs:
        if m.hero:
            for k in range(8):
                p = lerp3(base, top, k / 8)
                q = lerp3(base, top, (k + 1) / 8)
                r = .62 - .2 * (k + .5) / 8
                tube(m, p, q, r, CW_WHITE, "paint", segs)
                tube(m, lerp3(base, top, (k + 1) / 8 - .004), lerp3(base, top, (k + 1) / 8 + .004), r + .08,
                     CW_STEEL, "paint", segs)
                axis = unit(sub(top, base))
                side = unit(cross(axis, (1., 0., 0.)))
                other = cross(axis, side)
                for j in range(32):
                    a = math.tau * j / 32
                    offset = add(scaled3(side, math.cos(a) * (r + .05)), scaled3(other, math.sin(a) * (r + .05)))
                    bolt = add(q, offset)
                    tube(m, add(bolt, axis, -.06), add(bolt, axis, .06), .025, "#7d8388", "metal", 6)
        else:
            tube(m, base, lerp3(base, top, .5), .58, CW_WHITE, "paint", segs)
            tube(m, lerp3(base, top, .5), top, .46, CW_WHITE, "paint", segs)
        m.box((base[0] - 1.1, base[1] - 1.1, 0.), (base[0] + 1.1, base[1] + 1.1, .6), "#9e9a92", "concrete")
        m.solid((base[0] - 1.1, base[1] - 1.1, 0.), (base[0] + 1.1, base[1] + 1.1, .6))
    for sx in (-1, 1):
        foot_a, foot_b = legs[0 if sx < 0 else 2][0], legs[1 if sx < 0 else 3][0]
        head = legs[0 if sx < 0 else 2][1]
        for t in (.42, .7):
            p, q = lerp3(foot_a, head, t), lerp3(foot_b, head, t)
            tube(m, p, q, .28, CW_WHITE, "paint", m.seg(20, 8))
            m.solid((min(p[0], q[0]) - .3, min(p[1], q[1]), min(p[2], q[2]) - .3),
                    (max(p[0], q[0]) + .3, max(p[1], q[1]), max(p[2], q[2]) + .3))
        m.box((sx * CW_LEG_TOP_X - .7, -1.1, CW_HUB - 1.3), (sx * CW_LEG_TOP_X + .7, 1.1, CW_HUB + 1.0), CW_STEEL, "paint")
    m.cylinder((0., 0., CW_HUB), "X", .42, 2 * CW_LEG_TOP_X + 1.0, "#8d949a", "metal", m.seg(32, 10))
    m.box((-5.5, -4.5, 0.), (5.5, 4.5, .3), CW_DECK, "concrete")
    if not m.far:
        for sy in (-1, 1):
            y0, y1 = sorted((sy * 4.5, sy * 4.45))
            m.box((-5.5, y0, .3), (5.5, y1, 1.35), "#5f666b", "metal")
        m.box((-5.5, -4.5, 3.6), (-3.9, 4.5, 3.8), "#4b5459", "metal")
        m.box((3.9, -4.5, 3.6), (5.5, 4.5, 3.8), "#4b5459", "metal")
        for sx in (-1, 1):
            for sy in (-1, 1):
                m.box((sx * 4.7 - .1, sy * 4.2 - .1, .3), (sx * 4.7 + .1, sy * 4.2 + .1, 3.6), "#4b5459", "metal")
    if m.hero:
        for sx in (-1, 1):
            base, top = legs[0 if sx < 0 else 2]
            for k in range(96):
                p = lerp3(base, top, (k + .5) / 97)
                m.cylinder((p[0] - sx * .7, p[1], p[2]), "X", .025, .5, "#7d8388", "metal", 6)
            for y in [-4.4 + .2 * k for k in range(45)]:
                m.cylinder((sx * 5.45, y, .82), "Z", .02, 1.05, "#7d8388", "metal", 6)
        for k in range(24):
            a = math.tau * k / 24
            for sx in (-1, 1):
                m.cylinder((sx * (CW_LEG_TOP_X + .72), .7 * math.cos(a), CW_HUB + .7 * math.sin(a)), "X", .05, .08,
                           "#5d6368", "metal", 8)
    for base, top in legs:
        for k in range(6):
            p = lerp3(base, top, k / 6)
            q = lerp3(base, top, (k + 1) / 6)
            r = .7
            lo = (min(p[0], q[0]) - r, min(p[1], q[1]) - r, max(0., min(p[2], q[2]) - .1))
            hi = (max(p[0], q[0]) + r, max(p[1], q[1]) + r, max(p[2], q[2]) + .1)
            m.solid(lo, hi)
    m.solid((-5.5, -4.5, 0.), (5.5, 4.5, 3.8))
    m.solid((-CW_LEG_TOP_X - .7, -1.1, CW_HUB - 1.3), (CW_LEG_TOP_X + .7, 1.1, CW_HUB + 1.0))


PRITZKER_HALL = ((16.6, 21.3), (46.7, 21.3), (47.2, 6.7), (47.2, 5.7), (47.3, 3.2), (31.2, 2.9), (24.9, 2.8), (22.3, 2.7),
                 (22.2, .4), (16.7, .3), (-17.3, -.2), (-22.3, -.2), (-22.3, 1.7), (-25.6, 1.7), (-32.0, 1.6), (-45.9, 1.3),
                 (-46.0, 5.5), (-46.3, 19.8), (-16.3, 20.7))
PRITZKER_OPEN, PRITZKER_OPEN_TOP, PRITZKER_HALL_TOP, PRITZKER_HOUSE_TOP, PRITZKER_CREST = 17., 20., 14., 24., 36.6
PRITZKER_STEEL, PRITZKER_UNDER = (208., 213., 218.), (150., 157., 163.)
Ribbon = Tuple[Vec, Vec, Vec, Vec, float, float, float, Vec]


def frame_root(angle: float) -> Vec:
    dx, dz = math.sin(angle), math.cos(angle)
    centre = 10.
    reach = []
    if abs(dx) > 1e-6:
        reach.append((PRITZKER_OPEN + .6) / abs(dx))
    if dz > 1e-6:
        reach.append((PRITZKER_OPEN_TOP + 1.5 - centre) / dz)
    if dz < -1e-6:
        reach.append((centre - 1.5) / -dz)
    t = min(reach)
    return dx * t, .6, centre + dz * t


def pritzker_ribbons() -> list[Ribbon]:
    out: list[Ribbon] = []
    count = 17
    for i in range(count):
        angle = math.radians(-112. + 224. * i / (count - 1))
        side = 1. if angle > 0 else -1.
        root = frame_root(angle)
        top = max(0., math.cos(angle))
        if abs(angle) > math.radians(96):
            tip = (side * 33., -17., 2.5)
            w0, w1 = (4.5 if root[2] < 5. else 8.), 3.2
        else:
            rise = PRITZKER_OPEN_TOP + 1.5 + 12.9 * math.pow(top, .8) if top > 0 else 10. + 9. * math.cos(angle)
            tip = (math.sin(angle) * (18. + 28. * (1 - top)), -(3. + 24. * math.pow(top, 1.5)), rise)
            w0, w1 = 9. + 5. * top, 5.5 + 3.5 * top
        outward = (math.sin(angle), 0., math.cos(angle))
        span = math.dist(root, tip)
        c1 = add(add(root, outward, .3 * span), (0., 2.5 - 1.5 * top, 1.5 + 2.5 * top))
        c2 = add(lerp3(root, tip, .72), (0., 4. * top, 1.2 * top - .8 * (1 - top)))
        if top > .3:
            c2 = (c2[0], c2[1], min(c2[2], tip[2] - .2))
        twist = side * (.35 + .35 * hashed(i, 11))
        base = (math.cos(angle), 0., -math.sin(angle))
        out.append((root, c1, c2, tip, w0, w1, twist, base))
    return out


PRITZKER_RIBBONS = pritzker_ribbons()


def rotate_about(a: Vec, k: Vec, angle: float) -> Vec:
    c, s_ = math.cos(angle), math.sin(angle)
    kxa = cross(k, a)
    dot = k[0] * a[0] + k[1] * a[1] + k[2] * a[2]
    return (a[0] * c + kxa[0] * s_ + k[0] * dot * (1 - c), a[1] * c + kxa[1] * s_ + k[1] * dot * (1 - c),
            a[2] * c + kxa[2] * s_ + k[2] * dot * (1 - c))


def bezier(p: Sequence[Vec], t: float) -> Vec:
    u = 1 - t
    w0, w1, w2, w3 = u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t
    return (w0 * p[0][0] + w1 * p[1][0] + w2 * p[2][0] + w3 * p[3][0],
            w0 * p[0][1] + w1 * p[1][1] + w2 * p[2][1] + w3 * p[3][1],
            w0 * p[0][2] + w1 * p[1][2] + w2 * p[2][2] + w3 * p[3][2])


def ribbon(m: Model, spec: Ribbon, index: int, segs_u: int,
           segs_v: int) -> list[Tuple[Vec, Vec]]:
    root, c1, c2, tip, w0, w1, twist, base = spec
    controls = (root, c1, c2, tip)
    thick = .35
    top_rows: list[list[Vec]] = []
    low_rows: list[list[Vec]] = []
    for a in range(segs_u + 1):
        t = a / segs_u
        here = bezier(controls, t)
        ahead = bezier(controls, min(1., t + .01))
        behind = bezier(controls, max(0., t - .01))
        tangent = unit(sub(ahead, behind))
        width_dir = rotate_about(base, tangent, twist * t)
        along = sum(width_dir[i] * tangent[i] for i in range(3))
        width_dir = unit(sub(width_dir, scaled3(tangent, along)))
        normal = unit(cross(tangent, width_dir))
        if normal[1] > 0:
            normal = scaled3(normal, -1.)
        width = w0 + (w1 - w0) * t
        top_row = []
        low_row = []
        for b in range(segs_v + 1):
            v = b / segs_v - .5
            cup = .1 * width * (1 - 4 * v * v)
            point = add(add(here, width_dir, v * width), normal, cup)
            top_row.append(point)
            low_row.append(add(point, normal, -thick))
        top_rows.append(top_row)
        low_rows.append(low_row)
    piece = bmesh.new()
    top_v = [[piece.verts.new(p) for p in row] for row in top_rows]
    low_v = [[piece.verts.new(p) for p in row] for row in low_rows]
    alt: dict[bmesh.types.BMFace, Look] = {}
    sheen = .97 + .05 * hashed(index, 3)
    for a in range(segs_u):
        t = (a + .5) / segs_u
        light = tuple(c * sheen * (1 + .05 * t) for c in PRITZKER_STEEL)
        for b in range(segs_v):
            alt[piece.faces.new((top_v[a][b], top_v[a + 1][b], top_v[a + 1][b + 1], top_v[a][b + 1]))] = \
                (quantised(light, 3), "paint")
            alt[piece.faces.new((low_v[a][b + 1], low_v[a + 1][b + 1], low_v[a + 1][b], low_v[a][b]))] = \
                (quantised(PRITZKER_UNDER, 3), "paint")
        for b in (0, segs_v):
            quad = (top_v[a][b], low_v[a][b], low_v[a + 1][b], top_v[a + 1][b])
            alt[piece.faces.new(quad if b == 0 else quad[::-1])] = (quantised(PRITZKER_UNDER, 3), "paint")
    for a in (0, segs_u):
        ring = [top_v[a][b] for b in range(segs_v + 1)] + [low_v[a][b] for b in range(segs_v, -1, -1)]
        alt[piece.faces.new(ring if a == segs_u else ring[::-1])] = (quantised(PRITZKER_UNDER, 3), "paint")
    m.merge(piece, "#d0d5da", "paint", alt=alt)
    boxes = []
    chunk = max(1, segs_u // 4)
    for a0 in range(0, segs_u, chunk):
        pts = [p for rows in (top_rows, low_rows) for row in rows[a0:a0 + chunk + 1] for p in row]
        xs, ys, zs = [p[0] for p in pts], [p[1] for p in pts], [p[2] for p in pts]
        boxes.append(((min(xs), min(ys), min(zs)), (max(xs), max(ys), max(zs))))
    return boxes


def pritzker_pavilion(m: Model, w: float, d: float, h: float) -> None:
    banded(m, PRITZKER_HALL, [0., PRITZKER_HALL_TOP], [("#a9a39a", "concrete")], top=("#8e8b86", "concrete"))
    house = rect(-PRITZKER_OPEN - 1.2, 2.2, PRITZKER_OPEN + 1.2, 16.)
    banded(m, house, [0., PRITZKER_HOUSE_TOP], [("#55595d", "concrete")], top=("#6b6f73", "concrete"))
    frame = "#c3c8cd"
    for sx in (-1, 1):
        x0, x1 = sorted((sx * PRITZKER_OPEN, sx * (PRITZKER_OPEN + 1.2)))
        m.box((x0, -1., 0.), (x1, 2.2, PRITZKER_OPEN_TOP + 1.5), frame, "paint")
    m.box((-PRITZKER_OPEN - 1.2, -1., PRITZKER_OPEN_TOP), (PRITZKER_OPEN + 1.2, 2.2, PRITZKER_OPEN_TOP + 1.5), frame, "paint")
    m.box((-PRITZKER_OPEN, -1., 0.), (PRITZKER_OPEN, 2.15, PRITZKER_OPEN_TOP), "#3d4247", "paint")
    m.box((-PRITZKER_OPEN, -8., 0.), (PRITZKER_OPEN, -1., 1.3), "#7a5c40", "wood")
    if not m.far:
        m.box((-PRITZKER_OPEN + .5, -7.6, 1.3), (PRITZKER_OPEN - .5, -1., 1.32), "#8b6b4c", "wood")
        for k in range(9):
            x = -PRITZKER_OPEN + 2. + k * (2 * PRITZKER_OPEN - 4.) / 8
            m.box((x - .6, -1.05, PRITZKER_OPEN_TOP - 3.), (x + .6, -.95, PRITZKER_OPEN_TOP - .6), "#3a3f44", "metal")
    if m.hero:
        for k in range(int(2 * PRITZKER_OPEN / .15)):
            x = -PRITZKER_OPEN + .075 + k * .15
            m.box((x - .03, -7.62, 1.3), (x + .03, -1., 1.33), "#6f533a", "wood")
        for k in range(40):
            z = .5 + k * .5
            for sx in (-1, 1):
                m.box((sx * (PRITZKER_OPEN + .6) - .3, -1.04, z), (sx * (PRITZKER_OPEN + .6) + .3, -1., z + .04), "#a9aeb3",
                      "paint")
    segs_u, segs_v = (72, 12) if m.hero else ((5, 1) if m.far else (18, 5))
    boxes = []
    for index, spec in enumerate(PRITZKER_RIBBONS):
        boxes.extend(ribbon(m, spec, index, segs_u, segs_v))
    for lo, hi in boxes:
        m.solid((lo[0], lo[1], max(0., lo[2])), hi)
    xs = [p[0] for p in PRITZKER_HALL]
    ys = [p[1] for p in PRITZKER_HALL]
    m.solid((min(xs), min(ys), 0.), (max(xs), max(ys), PRITZKER_HALL_TOP))
    m.solid((-PRITZKER_OPEN - 1.2, -1., 0.), (PRITZKER_OPEN + 1.2, 16., PRITZKER_HOUSE_TOP))
    m.solid((-PRITZKER_OPEN, -8., 0.), (PRITZKER_OPEN, -1., 1.3))


TRELLIS_BEAMS = (
    ((49.7, 63.0), (48.7, 61.1), (34.0, 43.1), (26.5, 34.7), (17.7, 26.3), (8.9, 19.5), (0.0, 13.7), (-7.6, 9.8), (-17.1, 6.0), (-25.2, 4.0), (-32.8, 3.0), (-39.7, 3.1), (-46.9, 4.4), (-49.0, 4.9)),
    ((-47.4, -13.7), (-45.3, -14.0), (-39.4, -15.0), (-31.3, -15.3), (-24.1, -14.2), (-16.0, -12.4), (-7.0, -8.9), (0.5, -5.2), (10.3, 1.4), (17.4, 6.6), (27.7, 16.3), (34.1, 23.4), (41.5, 32.6), (48.8, 42.7), (50.0, 44.6)),
    ((50.4, 26.5), (49.3, 24.5), (34.0, 4.3), (26.6, -3.1), (17.3, -11.7), (11.3, -16.1), (0.9, -22.7), (-6.6, -26.1), (-14.7, -29.4), (-22.0, -31.1), (-29.2, -32.4), (-36.1, -32.8), (-40.6, -32.5), (-42.5, -32.3), (-44.6, -31.9)),
    ((-39.8, -50.5), (-37.8, -50.4), (-33.3, -50.2), (-27.8, -49.4), (-20.6, -47.9), (-13.5, -45.6), (-5.7, -42.4), (1.2, -39.0), (9.9, -33.8), (17.0, -28.7), (26.6, -20.6), (33.3, -13.9), (42.2, -3.0), (49.0, 6.1), (50.2, 8.0)),
    ((49.4, -10.2), (48.2, -12.1), (40.5, -21.8), (32.2, -31.1), (25.4, -37.5), (16.7, -44.8), (9.6, -50.0), (2.1, -55.1), (-11.4, -62.3), (-21.7, -66.5), (-28.5, -68.6), (-30.4, -69.3)),
    ((-23.4, -78.1), (-21.0, -77.6), (-16.2, -76.7), (-10.0, -75.0), (-3.8, -72.7), (2.5, -69.8), (15.8, -61.8), (23.9, -55.3), (31.7, -48.4), (40.3, -38.2), (46.0, -30.7), (47.2, -28.9)),
    ((43.0, -47.1), (41.8, -49.0), (34.2, -57.9), (26.4, -65.4), (15.1, -74.5), (2.7, -81.4), (-4.9, -84.8), (-10.5, -86.5), (-12.7, -87.1)),
    ((28.3, -77.0), (26.1, -76.8), (22.0, -76.1), (15.1, -74.5), (2.5, -69.8), (-4.5, -66.3), (-11.4, -62.3), (-20.3, -56.0), (-27.8, -49.4), (-36.8, -40.0), (-42.5, -32.3), (-43.8, -30.2)),
    ((-47.0, -11.8), (-45.3, -14.0), (-37.9, -23.4), (-29.2, -32.4), (-22.4, -38.5), (-13.5, -45.6), (-5.7, -50.5), (2.1, -55.1), (15.8, -61.8), (26.4, -65.4), (33.3, -67.5), (35.3, -67.9)),
    ((43.9, -49.0), (41.8, -49.0), (37.4, -48.9), (31.7, -48.4), (24.7, -47.1), (16.7, -44.8), (8.7, -42.0), (1.2, -39.0), (-6.7, -34.5), (-14.7, -29.4), (-23.1, -22.7), (-31.3, -15.3), (-38.3, -7.5), (-41.9, -2.9), (-46.9, 4.4), (-48.3, 6.3)),
    ((-49.7, 24.8), (-48.0, 22.4), (-40.4, 12.1), (-32.8, 3.0), (-25.6, -4.2), (-16.0, -12.4), (-7.6, -17.8), (0.9, -22.7), (8.8, -26.0), (17.0, -28.7), (32.2, -31.1), (46.0, -30.7), (48.3, -30.2)),
    ((50.4, -11.8), (48.2, -12.1), (41.0, -13.4), (33.3, -13.9), (25.3, -13.2), (17.3, -11.7), (8.9, -8.8), (0.5, -5.2), (-8.4, 0.0), (-17.1, 6.0), (-26.3, 14.2), (-33.8, 22.0), (-40.8, 30.4), (-48.4, 40.8), (-49.6, 42.8)),
    ((-50.1, 61.1), (-48.8, 59.1), (-40.1, 48.3), (-34.2, 41.7), (-26.0, 33.2), (-17.7, 25.6), (-9.2, 19.2), (0.0, 13.7), (8.3, 9.9), (17.4, 6.6), (25.8, 5.0), (34.0, 4.3), (41.6, 4.8), (49.0, 6.1), (51.1, 6.6)),
    ((49.4, 81.1), (48.3, 79.3), (32.3, 61.5), (25.0, 54.3), (17.5, 47.2), (9.7, 41.1), (-0.2, 34.0), (-7.7, 30.0), (-17.7, 25.6), (-25.8, 23.3), (-33.8, 22.0), (-40.9, 21.8), (-48.0, 22.4), (-49.9, 22.9)),
    ((51.2, 25.0), (49.3, 24.5), (42.0, 23.5), (34.1, 23.4), (25.6, 24.4), (17.7, 26.3), (7.4, 30.2), (-0.2, 34.0), (-9.1, 39.5), (-18.4, 46.5), (-32.8, 60.1), (-48.8, 77.2), (-50.3, 79.1)),
    ((-51.1, 77.6), (-48.8, 77.2), (-32.3, 80.0), (-29.1, 81.7)),
    ((-10.9, 65.8), (-14.2, 64.7), (-32.8, 60.1), (-48.8, 59.1), (-50.7, 59.0)),
    ((5.9, 67.2), (12.7, 65.2), (23.2, 62.9), (32.3, 61.5), (41.8, 60.8), (48.7, 61.1), (50.7, 61.1)),
    ((24.5, 75.6), (12.7, 65.2), (-0.6, 55.7), (-8.4, 51.4), (-18.4, 46.5), (-26.3, 43.8), (-34.2, 41.7), (-41.1, 40.9), (-48.4, 40.8), (-50.3, 40.9)),
    ((27.8, 81.8), (31.0, 81.2), (40.0, 79.1), (48.3, 79.3), (50.4, 79.6)),
    ((-39.9, 87.1), (-32.3, 80.0), (-24.8, 73.7), (-14.2, 64.7), (-0.6, 55.7), (8.6, 51.0), (17.5, 47.2), (26.7, 44.4), (34.0, 43.1), (40.9, 42.5), (48.8, 42.7), (51.1, 42.9)),
)

TRELLIS_PIPE, TRELLIS_STEEL = .3, "#c2c7cb"


def rod(m: Model, a: Vec, b: Vec, radius: float, color: str, part: str) -> None:
    axis = unit(sub(b, a))
    side = unit(cross(axis, (0., 0., 1.)))
    up = cross(side, axis)
    corners = [add(scaled3(side, radius * math.cos(math.tau * k / 3)), scaled3(up, radius * math.sin(math.tau * k / 3)))
               for k in range(3)]
    piece = bmesh.new()
    lo = [piece.verts.new(add(a, c)) for c in corners]
    hi = [piece.verts.new(add(b, c)) for c in corners]
    for k in range(3):
        j = (k + 1) % 3
        face = piece.faces.new((lo[k], lo[j], hi[j], hi[k]))
        face.normal_update()
        mid = face.calc_center_median()
        centre = Vector3(lerp3(a, b, .5))
        if face.normal.dot(mid - centre) < 0:
            face.normal_flip()
    m.merge(piece, color, part, recalc=False)


def trellis_height(x: float, y: float) -> float:
    return 12.5 + 3.5 * (1 - min(1., (x / 52.) ** 2))


def trellis(m: Model, w: float, d: float, h: float) -> None:
    sides = 24 if m.hero else (3 if m.far else 6)
    for beam in TRELLIS_BEAMS:
        points = list(beam)
        if m.hero:
            fine: list[Flat] = []
            for p0, p1 in zip(points, points[1:]):
                steps = max(1, int(math.dist(p0, p1) / 1.5))
                fine.extend((p0[0] + (p1[0] - p0[0]) * k / steps, p0[1] + (p1[1] - p0[1]) * k / steps) for k in range(steps))
            fine.append(points[-1])
            points = fine
        elif m.far:
            points = points[::3] + ([points[-1]] if (len(points) - 1) % 3 else [])
        path = [(x, y, trellis_height(x, y)) for x, y in points]
        for a, b in zip(path, path[1:]):
            if m.far:
                rod(m, a, b, TRELLIS_PIPE * 2.5, TRELLIS_STEEL, "paint")
            else:
                tube(m, a, b, TRELLIS_PIPE, TRELLIS_STEEL, "paint", sides)
            pad = TRELLIS_PIPE + .05
            m.solid((min(a[0], b[0]) - pad, min(a[1], b[1]) - pad, min(a[2], b[2]) - pad),
                    (max(a[0], b[0]) + pad, max(a[1], b[1]) + pad, max(a[2], b[2]) + pad))
        for end, (x, y, z) in enumerate((path[0], path[-1])):
            if m.far and (end + TRELLIS_BEAMS.index(beam)) % 2:
                continue
            m.box((x - .7, y - .7, 0.), (x + .7, y + .7, z - TRELLIS_PIPE), "#a7a29a", "concrete")
            m.solid((x - .7, y - .7, 0.), (x + .7, y + .7, z))
            if m.hero:
                m.box((x - .9, y - .9, z - TRELLIS_PIPE - .3), (x + .9, y + .9, z - TRELLIS_PIPE), "#8f949a", "metal")
        if m.hero:
            for k in range(2, len(path) - 2, 9):
                x, y, z = path[k]
                m.cylinder((x, y, z - .9), "Z", .04, 1.2, "#5f6569", "metal", 8)
                m.box((x - .45, y - .35, z - 2.2), (x + .45, y + .35, z - 1.3), "#2c3034", "paint")
                for j in range(6):
                    m.box((x - .4, y - .36, z - 2.1 + j * .14), (x + .4, y - .35, z - 2.05 + j * .14), "#4a4f54", "metal")


CROWN_W, CROWN_D, CROWN_H, CROWN_BASE = 6.7, 4.7, 15.24, .35
CROWN_BLOCK, CROWN_FRAME = (214., 226., 228.), "#aeb4b8"


def crown_face(u: float, v: float) -> Tuple[float, float, float]:
    def inside(cx: float, cy: float, rx: float, ry: float) -> float:
        return ((u - cx) / rx) ** 2 + ((v - cy) / ry) ** 2

    head = inside(0., .52, .82, .42)
    if head > 1.:
        return 40., 56., 66.
    tone: Tuple[float, float, float] = (201., 160., 128.)
    if v > .8 and head > .45:
        return 52., 40., 33.
    for side in (-1., 1.):
        if inside(side * .3, .63, .15, .045) < 1.:
            return (238., 236., 230.) if inside(side * .3, .63, .06, .04) > 1. else (46., 38., 34.)
        if inside(side * .3, .71, .17, .02) < 1.:
            return 70., 52., 40.
        if inside(side * .48, .42, .14, .08) < 1.:
            tone = (212., 150., 124.)
    if inside(0., .5, .07, .1) < 1.:
        return 182., 140., 110.
    if inside(0., .3, .2, .045) < 1.:
        return (160., 82., 74.) if abs(v - .3) > .012 else (60., 30., 30.)
    shade_y = .88 + .12 * v
    return tone[0] * shade_y, tone[1] * shade_y, tone[2] * shade_y


def crown_tower(m: Model, w: float, d: float, h: float) -> None:
    hw, hd = CROWN_W / 2, CROWN_D / 2
    m.box((-hw - .25, -hd - .25, 0.), (hw + .25, hd + .25, CROWN_BASE), "#1d2124", "masonry")
    block = (.15, .15) if m.hero else ((CROWN_W, CROWN_H) if m.far else (.84, 1.2))
    pixels = (48, 108) if m.hero else ((3, 6) if m.far else (16, 36))
    z0, z1 = CROWN_BASE, CROWN_H
    faces = (((-hw, -hd), (hw, -hd), True), ((hw, -hd), (hw, hd), False), ((hw, hd), (-hw, hd), False),
             ((-hw, hd), (-hw, -hd), False))
    for a, b, screen in faces:
        length = math.dist(a, b)
        cols, rows = (pixels if screen else (max(1, round(length / block[0])), max(1, round((z1 - z0) / block[1]))))
        piece = bmesh.new()
        grid = [[piece.verts.new((a[0] + (b[0] - a[0]) * i / cols, a[1] + (b[1] - a[1]) * i / cols,
                                  z0 + (z1 - z0) * k / rows)) for k in range(rows + 1)] for i in range(cols + 1)]
        alt: dict[bmesh.types.BMFace, Look] = {}
        for i in range(cols):
            for k in range(rows):
                face = piece.faces.new((grid[i][k], grid[i + 1][k], grid[i + 1][k + 1], grid[i][k + 1]))
                if screen:
                    u = (i + .5) / cols * 2 - 1
                    v = (k + .5) / rows
                    alt[face] = (quantised(crown_face(u, v), 3), "glow")
                else:
                    jitter = .97 + .05 * hashed(i, k)
                    alt[face] = (quantised(tuple(c * jitter for c in CROWN_BLOCK), 3), "glass")
        m.merge(piece, "#d6e2e4", "glass", alt=alt, recalc=False)
    cap(m, rect(-hw, -hd, hw, hd), CROWN_H, ("#c9d4d6", "glass"))
    if not m.far:
        for sx in (-1, 1):
            for sy in (-1, 1):
                x0, x1 = sorted((sx * hw, sx * (hw + .08)))
                y0, y1 = sorted((sy * hd, sy * (hd + .08)))
                m.box((x0, y0, CROWN_BASE), (x1, y1, CROWN_H + .1), CROWN_FRAME, "metal")
        for z in (CROWN_BASE, CROWN_H):
            m.box((-hw - .08, -hd - .08, z - .05), (hw + .08, hd + .08, z + .1), CROWN_FRAME, "metal")
        for sx in (-1, 1):
            x0, x1 = sorted((sx * hw, sx * (hw + .03)))
            upright(m, (x0, -hd, CROWN_BASE + .2), (x1, hd, CROWN_H - .1), "#e2eef2", "clear")
        y0, y1 = sorted((hd, hd + .03))
        upright(m, (-hw, y0, CROWN_BASE + .2), (hw, y1, CROWN_H - .1), "#e2eef2", "clear")
    if m.hero:
        for k in range(int(CROWN_W / .5)):
            x = -hw + .25 + k * .5
            m.box((x - .03, -hd - .1, CROWN_H + .1), (x + .03, hd + .1, CROWN_H + .16), CROWN_FRAME, "metal")
    m.solid((-hw - .25, -hd - .25, 0.), (hw + .25, hd + .25, CROWN_BASE))
    m.solid((-hw - .08, -hd - .08, CROWN_BASE), (hw + .08, hd + .08, CROWN_H + .16 if m.hero else CROWN_H + .1))


BUCK_RIM = ((-30.6, -32.5), (-30.9, -24.2), (-35.7, -20.4), (-38.7, -16.6), (-40.8, -12.9), (-42.3, -8.8), (-43.1, -4.4),
            (-43.3, .2), (-42.7, 4.4), (-41.6, 8.5), (-39.7, 12.3), (-37.5, 15.4), (-34.8, 18.3), (-31.5, 20.9),
            (-31.6, 28.9), (-23.6, 29.1), (-20.6, 33.1), (-17.3, 36.1), (-13.3, 38.8), (-9.6, 40.3), (-5.4, 41.4),
            (-1.4, 41.8), (3.4, 41.5), (8.3, 40.2), (12.2, 38.4), (15.7, 36.0), (18.9, 33.0), (21.1, 30.0), (29.3, 30.0),
            (29.6, 21.9), (33.7, 18.8), (36.0, 16.3), (38.0, 13.6), (40.0, 10.1), (41.4, 6.1), (42.2, 1.9), (42.2, -2.6),
            (41.4, -7.5), (39.8, -12.0), (37.2, -16.4), (34.1, -20.0), (30.3, -23.2), (30.4, -31.3), (22.4, -31.5),
            (19.7, -35.3), (16.7, -38.1), (13.1, -40.6), (9.3, -42.4), (5.1, -43.6), (.4, -44.2), (-3.8, -43.9),
            (-8.0, -42.9), (-12.3, -41.2), (-16.3, -38.7), (-19.5, -35.7), (-22.5, -32.2))
BUCK_MARBLE, BUCK_LIP, BUCK_WATER, BUCK_BRONZE = "#d6b6a4", "#e2c7b6", "#557f95", "#4d5a4c"
BUCK_WALL, BUCK_POOL = .75, .45
BUCK_PROFILE = ((0., 0.), (15.7, 0.), (15.7, 1.55), (15.15, 1.55), (15.15, 1.15), (6.5, 1.15), (5.2, 1.65), (4.6, 2.6),
                (4.4, 3.4), (6.5, 3.85), (9.15, 4.3), (9.15, 4.8), (8.8, 4.8), (8.8, 4.5), (3.0, 4.5), (2.4, 5.0),
                (2.0, 5.9), (2.8, 6.0), (3.66, 6.3), (3.66, 6.72), (3.42, 6.72), (3.42, 6.45), (1.2, 6.45), (.9, 6.9),
                (.62, 7.35), (.35, 7.6), (0., 7.62))
BUCK_TIERS = ((15.45, 1.55), (9.0, 4.8), (3.55, 6.72))
BUCK_FAR = ((0., 0.), (15.7, 0.), (15.7, 1.55), (6., 1.55), (9.15, 4.3), (9.15, 4.8), (3.66, 6.3), (3.66, 6.72), (.6, 7.35),
            (0., 7.62))


def lathe(m: Model, profile: Sequence[Flat], segments: int, look: Callable[[int], Look]) -> None:
    piece = bmesh.new()
    rows = []
    for r, z in profile:
        if r < 1e-6:
            v = piece.verts.new((0., 0., z))
            rows.append([v] * segments)
        else:
            rows.append([piece.verts.new((r * math.cos(math.tau * k / segments), r * math.sin(math.tau * k / segments), z))
                         for k in range(segments)])
    alt: dict[bmesh.types.BMFace, Look] = {}
    count = len(profile)
    for i in range(count):
        j = (i + 1) % count
        (r0, z0), (r1, z1) = profile[i], profile[j]
        if r0 < 1e-6 and r1 < 1e-6:
            continue
        nr, nz = z1 - z0, -(r1 - r0)
        for k in range(segments):
            kk = (k + 1) % segments
            verts = [rows[i][k], rows[i][kk], rows[j][kk], rows[j][k]]
            unique = []
            for v in verts:
                if v not in unique:
                    unique.append(v)
            if len(unique) < 3:
                continue
            face = piece.faces.new(unique)
            face.normal_update()
            theta = math.tau * (k + .5) / segments
            if face.normal.dot(Vector3((nr * math.cos(theta), nr * math.sin(theta), nz))) < 0:
                face.normal_flip()
            alt[face] = look(i)
    m.merge(piece, BUCK_MARBLE, "masonry", alt=alt, recalc=False)


def swept_tube(m: Model, points: Sequence[Vec], radii: Sequence[float], sides: int, color: str, part: str) -> None:
    count = len(points)
    tangents = []
    for i in range(count):
        a, b = points[max(0, i - 1)], points[min(count - 1, i + 1)]
        tangents.append(unit(sub(b, a)))
    first = tangents[0]
    seed = (0., 0., 1.) if abs(first[2]) < .9 else (1., 0., 0.)
    normal = unit(cross(first, seed))
    piece = bmesh.new()
    rings = []
    for i in range(count):
        t = tangents[i]
        along = normal[0] * t[0] + normal[1] * t[1] + normal[2] * t[2]
        normal = unit(sub(normal, scaled3(t, along)))
        binormal = cross(t, normal)
        rings.append([piece.verts.new(add(points[i], add(scaled3(normal, radii[i] * math.cos(math.tau * k / sides)),
                                                         scaled3(binormal, radii[i] * math.sin(math.tau * k / sides)))))
                      for k in range(sides)])
    for i in range(count - 1):
        for k in range(sides):
            j = (k + 1) % sides
            piece.faces.new((rings[i][k], rings[i][j], rings[i + 1][j], rings[i + 1][k]))
    piece.faces.new(rings[0])
    piece.faces.new(rings[-1])
    m.merge(piece, color, part, recalc=True)


def curve_through(points: Sequence[Vec], per: int) -> list[Vec]:
    out: list[Vec] = []
    count = len(points)
    for i in range(count - 1):
        p0, p1, p2, p3 = points[max(0, i - 1)], points[i], points[i + 1], points[min(count - 1, i + 2)]
        for k in range(per):
            t = k / per
            t2, t3 = t * t, t * t * t
            out.append((.5 * (2 * p1[0] + (p2[0] - p0[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2
                              + (3 * p1[0] - p0[0] - 3 * p2[0] + p3[0]) * t3),
                        .5 * (2 * p1[1] + (p2[1] - p0[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2
                              + (3 * p1[1] - p0[1] - 3 * p2[1] + p3[1]) * t3),
                        .5 * (2 * p1[2] + (p2[2] - p0[2]) * t + (2 * p0[2] - 5 * p1[2] + 4 * p2[2] - p3[2]) * t2
                              + (3 * p1[2] - p0[2] - 3 * p2[2] + p3[2]) * t3)))
    out.append(points[-1])
    return out


def seahorse(m: Model, x: float, y: float, heading: float, hero: bool) -> None:
    c, s_ = math.cos(heading), math.sin(heading)

    def at(fwd: float, side: float, z: float) -> Vec:
        return x + fwd * c - side * s_, y + fwd * s_ + side * c, z

    body_sides, limb_sides, per = (24, 12, 4) if hero else (12, 6, 1)
    m.sphere(at(0., 0., 1.7), 1.15, BUCK_BRONZE, "metal", body_sides, squash=.75)
    m.sphere(at(1.6, 0., 3.85), .55, BUCK_BRONZE, "metal", body_sides, squash=.85)
    neck = curve_through([at(.4, 0., 2.0), at(1.0, 0., 3.0), at(1.6, 0., 3.85), at(2.45, 0., 3.4)], per)
    neck_r = [.55 - .3 * k / (len(neck) - 1) for k in range(len(neck))]
    swept_tube(m, neck, neck_r, body_sides, BUCK_BRONZE, "metal")
    for side in (-.55, .55):
        fin = curve_through([at(.7, side, 1.6), at(1.6, side * 1.4, 2.3), at(2.1, side * 1.5, 1.4)], per)
        swept_tube(m, fin, [.14 - .03 * k / (len(fin) - 1) for k in range(len(fin))], limb_sides, BUCK_BRONZE, "metal")
    tail = curve_through([at(-.8, 0., 1.5), at(-2.0, 0., 1.1), at(-2.9, 0., 1.5), at(-3.3, 0., 2.3), at(-2.9, 0., 2.9),
                          at(-2.3, 0., 2.7)], per)
    swept_tube(m, tail, [.45 - .3 * k / (len(tail) - 1) for k in range(len(tail))], body_sides, BUCK_BRONZE, "metal")
    if hero:
        for k in range(10):
            t = k / 9
            p0 = at(1.3 - .9 * t, 0., 3.7 - 1.6 * t)
            m.box((p0[0] - .06, p0[1] - .06, p0[2]), (p0[0] + .06, p0[1] + .06, p0[2] + .45), "#3f4a3e", "metal")
    m.solid((x - 2.6, y - 2.6, BUCK_POOL), (x + 2.6, y + 2.6, 4.45))


def buckingham(m: Model, w: float, d: float, h: float) -> None:
    rim = BUCK_RIM
    inner = [(x * .985, y * .985) for x, y in rim]
    strip(m, lifted(rim, 0.), lifted(rim, BUCK_WALL), lambda i: (BUCK_LIP, "masonry"))
    if m.far:
        cap(m, rim, BUCK_WALL - .3, (BUCK_WATER, "glass"))
        lathe(m, BUCK_FAR, 12, lambda i: (BUCK_MARBLE, "masonry"))
    if not m.far:
        strip(m, lifted(rim, BUCK_WALL), lifted(inner, BUCK_WALL), lambda i: ("#e8d2c3", "masonry"), inward=True)
        strip(m, lifted(inner, BUCK_POOL), lifted(inner, BUCK_WALL), lambda i: (BUCK_MARBLE, "masonry"), inward=True)
    if not m.far:
        cap(m, inner, BUCK_POOL, (BUCK_WATER, "glass"))
    segments = 288 if m.hero else 48

    def look(i: int) -> Look:
        (r0, z0), (r1, z1) = BUCK_PROFILE[i], BUCK_PROFILE[(i + 1) % len(BUCK_PROFILE)]
        if abs(z1 - z0) < 1e-6 and z0 in (1.15, 4.5, 6.45) and min(r0, r1) > .5:
            return BUCK_WATER, "glass"
        if abs(z1 - z0) < 1e-6 and z0 in (1.55, 4.8, 6.72):
            return BUCK_LIP, "masonry"
        return BUCK_MARBLE, "masonry"

    if not m.far:
        lathe(m, BUCK_PROFILE, segments, look)
        for radius, z in BUCK_TIERS if m.hero else ():
            shells = 48
            for k in range(shells):
                a = math.tau * (k + .5) / shells
                m.sphere((radius * 1.012 * math.cos(a), radius * 1.012 * math.sin(a), z - .32), .28 * (radius / 15.) ** .3,
                         BUCK_LIP, "masonry", 10 if m.hero else 4, squash=.7)
        for k in range(8):
            a = math.tau * k / 8 + math.pi / 8
            m.box((4.45 * math.cos(a) - .25, 4.45 * math.sin(a) - .25, 1.15), (4.45 * math.cos(a) + .25,
                  4.45 * math.sin(a) + .25, 3.5), BUCK_LIP, "masonry")
    if m.hero:
        for radius, z in BUCK_TIERS:
            for k in range(96):
                turn = math.tau * k / 96
                m.box((radius * math.cos(turn) - .05, radius * math.sin(turn) - .05, z - .9), (radius * math.cos(turn) + .05,
                      radius * math.sin(turn) + .05, z - .35), "#c9a896", "masonry")
        for k in range(len(rim)):
            e0, e1 = rim[k], rim[(k + 1) % len(rim)]
            for t in (.25, .75):
                px, py = e0[0] + (e1[0] - e0[0]) * t, e0[1] + (e1[1] - e0[1]) * t
                m.box((px - .12, py - .12, BUCK_WALL), (px + .12, py + .12, BUCK_WALL + .05), "#c9a896", "masonry")
    for sx in (-1, 1):
        for sy in (-1, 1):
            heading = math.atan2(-sy, -sx)
            for offset in (-1.6, 1.6):
                cx = sx * 27.5 - math.sin(heading) * offset
                cy = sy * 27.5 + math.cos(heading) * offset
                if m.far:
                    m.box((cx - 1.2, cy - 1.2, BUCK_POOL), (cx + 1.2, cy + 1.2, 3.9), BUCK_BRONZE, "metal")
                    m.solid((cx - 2.6, cy - 2.6, BUCK_POOL), (cx + 2.6, cy + 2.6, 4.45))
                else:
                    seahorse(m, cx, cy, heading, m.hero)
    for k in range(len(rim)):
        e0, e1 = rim[k], rim[(k + 1) % len(rim)]
        m.solid((min(e0[0], e1[0]) - .05, min(e0[1], e1[1]) - .05, 0.), (max(e0[0], e1[0]) + .05, max(e0[1], e1[1]) + .05,
                                                                           BUCK_WALL))
    m.solid((-43.3, -44.2, 0.), (42.2, 41.8, BUCK_POOL))
    for (r0, z0), (r1, z1) in ((((15.7, 0.), (15.7, 1.55))), ((6.5, 1.15), (6.5, 3.85)), ((9.2, 3.85), (9.2, 4.8)),
                               ((2.4, 4.5), (2.4, 6.0)), ((3.7, 6.0), (3.7, 6.72)), ((.95, 6.45), (.95, 7.62))):
        m.solid((-r0, -r0, z0), (r0, r0, z1))


def buckingham_jets(m: Model, w: float, d: float, h: float) -> None:
    water = "#e6f2f8"
    sides = 8 if m.hero else 3

    def arc(start: Vec, end: Vec, peak: float, steps: int) -> None:
        pts = []
        for k in range(steps + 1):
            t = k / steps
            p0 = lerp3(start, end, t)
            pts.append((p0[0], p0[1], p0[2] + 4 * peak * t * (1 - t)))
        for a, b in zip(pts, pts[1:]):
            if m.hero:
                tube(m, a, b, .07, water, "clear", sides)
            else:
                rod(m, a, b, .1, water, "clear")

    if m.far:
        tube(m, (0., 0., 7.6), (0., 0., 46.), .9, water, "clear", 4)
    else:
        lathe_water = [(0., 7.6)] + [(r, z) for z, r in ((7.6, .5), (20., .42), (34., .34), (42., .55), (45., .9),
                                                           (46., .4))] + [(0., 46.)]
        lathe(m, lathe_water, 24 if m.hero else 8, lambda i: (water, "clear"))
    if m.far:
        for k in range(8):
            a = math.tau * k / 8
            tube(m, (15.45 * math.cos(a), 15.45 * math.sin(a), 1.6), (12. * math.cos(a), 12. * math.sin(a), 6.), .4, water,
                 "clear", 3)
    steps = 14 if m.hero else (3 if m.far else 6)
    seahorse_jets(arc, steps)
    if m.far:
        return
    for radius, z, count, reach, peak in ((15.45, 1.6, 24, -4.5, 4.), (9.0, 4.85, 16, -3.2, 3.), (3.55, 6.75, 12, -1.6, 2.2)):
        for k in range(count):
            a = math.tau * (k + .5) / count
            start = (radius * math.cos(a), radius * math.sin(a), z)
            end = ((radius + reach) * math.cos(a), (radius + reach) * math.sin(a), z - .8)
            arc(start, end, peak, steps)


def seahorse_jets(arc: Callable[[Vec, Vec, float, int], None], steps: int) -> None:
    for sx in (-1, 1):
        for sy in (-1, 1):
            heading = math.atan2(-sy, -sx)
            for offset in (-1.6, 1.6):
                cx = sx * 27.5 - math.sin(heading) * offset + math.cos(heading) * 2.4
                cy = sy * 27.5 + math.cos(heading) * offset + math.sin(heading) * 2.4
                end = (cx + math.cos(heading) * 9., cy + math.sin(heading) * 9., BUCK_POOL)
                arc((cx, cy, 3.4), end, 3.5, steps)


NP_HALL = ((37.9, -21.6), (38.1, -28.5), (38.1, -29.8), (38.1, -36.3), (38.1, -38.0), (26.9, -38.2), (26.8, -37.3), (17.8, -37.5), (9.3, -37.7), (1.2, -37.9), (-17.5, -38.3), (-25.1, -38.5), (-24.9, -42.9), (-34.8, -43.3), (-36.2, -43.3), (-36.5, -30.3), (-36.6, -26.3), (-36.9, -16.9), (-37.1, -0.3), (-37.2, 5.5), (-37.3, 10.2), (-37.4, 16.7), (-37.5, 24.5), (-37.7, 28.9), (-37.9, 43.1), (-27.4, 43.3), (-27.2, 37.2), (-25.4, 37.2), (-23.6, 37.2), (-20.0, 37.3), (-20.0, 38.8), (-17.6, 38.9), (-12.6, 39.0), (-10.6, 39.0), (17.4, 39.6), (18.8, 39.7), (23.1, 39.7), (25.0, 39.8), (25.0, 40.6), (30.5, 40.8), (36.1, 40.9), (36.2, 39.9), (36.6, 32.8), (36.6, 31.6), (36.8, 23.9), (36.9, 20.5), (36.0, 20.5), (36.9, 1.6))
NP_TOWERS = (((-29.0, -22.9), (-25.4, -25.8), (-25.3, -30.3), (-28.8, -33.4), (-33.0, -33.5), (-36.5, -30.3), (-36.6, -26.3), (-33.3, -22.9)),
             ((-34.5, 32.2), (-30.2, 32.2), (-27.0, 29.4), (-26.9, 24.7), (-29.9, 21.8), (-34.3, 21.6), (-37.5, 24.5), (-37.7, 28.9)))
NP_EAVE, NP_TOWER_TOP, NP_BRICK, NP_TRIM, NP_COPPER = 15.5, 30., "#c0966f", "#e3d6c0", "#6f9c8a"


def np_tower(m: Model, ring: Sequence[Flat]) -> None:
    cx = sum(p[0] for p in ring) / len(ring)
    cy = sum(p[1] for p in ring) / len(ring)
    looks: list[Look] = [(NP_BRICK, "masonry"), (NP_TRIM, "masonry"), (NP_BRICK, "masonry"), (NP_TRIM, "masonry"),
                         ("#2d3236", "glass"), (NP_TRIM, "masonry")]
    levels = [0., NP_EAVE - 1., NP_EAVE, 23., 23.8, 27.4, NP_TOWER_TOP - 1.2]
    if m.far:
        banded(m, ring, [0., NP_TOWER_TOP - 1.2], [(NP_BRICK, "masonry")], top=(NP_TRIM, "masonry"))
    else:
        cols = (lambda span: max(1, round(span / .6))) if m.hero else (lambda span: 2)
        banded(m, ring, levels, looks, top=(NP_TRIM, "masonry"), cols=cols,
               cell=lambda e, i, k: (NP_TRIM, "masonry") if k == 4 and i % 2 == 0 else looks[k])
    cornice = [(cx + (x - cx) * 1.08, cy + (y - cy) * 1.08) for x, y in ring]
    strip(m, lifted(cornice, NP_TOWER_TOP - 1.2), lifted(cornice, NP_TOWER_TOP - .5), lambda i: (NP_TRIM, "masonry"))
    strip(m, lifted(ring, NP_TOWER_TOP - 1.2), lifted(cornice, NP_TOWER_TOP - 1.2), lambda i: (NP_TRIM, "masonry"))
    apex = (cx, cy, NP_TOWER_TOP + 4.2)
    piece = bmesh.new()
    base = [piece.verts.new((x, y, NP_TOWER_TOP - .5)) for x, y in ccw(cornice)]
    top = piece.verts.new(apex)
    for k in range(len(base)):
        piece.faces.new((base[k], base[(k + 1) % len(base)], top))
    m.merge(piece, NP_COPPER, "metal")
    m.cylinder((cx, cy, NP_TOWER_TOP + 5.2), "Z", .08, 2.2, "#4a4f53", "metal", m.seg(8, 4))
    if m.hero:
        for x, y in ring:
            m.box((x - .25, y - .25, 0.), (x + .25, y + .25, NP_TOWER_TOP - 1.2), NP_TRIM, "masonry")
        for k in range(len(ring)):
            a, b = ring[k], ring[(k + 1) % len(ring)]
            for t in (.3, .5, .7):
                px, py = a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
                m.box((px - .12, py - .12, 23.8), (px + .12, py + .12, 27.4), NP_TRIM, "masonry")
    xs = [p[0] for p in cornice]
    ys = [p[1] for p in cornice]
    m.solid((min(xs), min(ys), 0.), (max(xs), max(ys), NP_TOWER_TOP - .5))
    m.solid((cx - 2.5, cy - 2.5, NP_TOWER_TOP - .5), (cx + 2.5, cy + 2.5, NP_TOWER_TOP + 4.2))
    m.solid((cx - .15, cy - .15, NP_TOWER_TOP + 4.2), (cx + .15, cy + .15, NP_TOWER_TOP + 6.3))


NP_GLASS, NP_STONE = "#2f3a42", "#d8cdb8"


def np_facade(m: Model, hall: Sequence[Flat]) -> None:
    if m.hero:
        levels = [0., .6, 1.2, 1.5, 4.2, 4.8, 5.6, 5.9, 8.8, 9.4, 10.2, 10.5, 13.2, 13.8, 14.6, NP_EAVE]
        kinds = "TSsGHBsGHBsGHBT"
        step, period = .35, 3
    else:
        levels = [0., 1.2, 4.8, 5.6, 9.4, 10.2, 13.8, NP_EAVE]
        kinds = "TGBGBGT"
        step, period = 4.5, 2
    palette: dict[str, Look] = {"T": (NP_TRIM, "masonry"), "S": (NP_STONE, "masonry"), "s": (NP_TRIM, "masonry"),
                                "G": (NP_GLASS, "glass"), "H": ("#b18763", "masonry"), "B": (NP_BRICK, "masonry")}
    looks = [palette[c] for c in kinds]

    def cell(e: int, i: int, k: int) -> Look:
        if kinds[k] == "G" and i % period == 0:
            return NP_BRICK, "masonry"
        return looks[k]

    banded(m, hall, levels, looks, top=("#8d8478", "concrete"), cols=lambda span: max(1, round(span / step)), cell=cell)


def np_portal(m: Model) -> None:
    x0 = -38.3
    m.box((x0, -10., 0.), (x0 + .4, 10., 11.5), NP_TRIM, "masonry")
    m.box((x0 - .05, -7., 0.), (x0 + .05, 7., 4.8), NP_GLASS, "glass")
    strips = m.seg(32, 10)
    for k in range(strips):
        a0, a1 = math.pi * k / strips, math.pi * (k + 1) / strips
        y0, y1 = sorted((7. * math.cos(a0), 7. * math.cos(a1)))
        rise = 5. * math.sin((a0 + a1) / 2)
        m.box((x0 - .05, y0, 4.8), (x0 + .05, y1, 4.8 + rise), NP_GLASS, "glass")
    gable = [(x0 - .1, -12., NP_EAVE), (x0 - .1, 12., NP_EAVE), (x0 - .1, 0., NP_EAVE + 5.)]
    convex(m, gable + [(x0 + 3., p[1], p[2]) for p in gable], ((0, 1, 2), (3, 4, 5), (0, 1, 4, 3), (1, 2, 5, 4),
                                                               (2, 0, 3, 5)), NP_TRIM, "masonry")
    m.solid((x0 - .1, -12., NP_EAVE), (x0 + 3., 12., NP_EAVE + 5.))
    if m.hero:
        for k in range(28):
            y = -6.75 + k * .5
            m.box((x0 - .09, y - .04, 0.), (x0 - .03, y + .04, 4.8 + 5. * math.sqrt(max(0., 1 - (y / 7.) ** 2))),
                  NP_TRIM, "masonry")
        for z in (1.6, 3.2, 4.8, 6.6, 8.2):
            half = 7. if z <= 4.8 else 7. * math.sqrt(max(0., 1 - ((z - 4.8) / 5.) ** 2))
            m.box((x0 - .09, -half, z - .04), (x0 - .03, half, z + .04), NP_TRIM, "masonry")


def navy_pier_headhouse(m: Model, w: float, d: float, h: float) -> None:
    hall = NP_HALL
    if m.far:
        banded(m, hall, [0., NP_EAVE], [(NP_BRICK, "masonry")], top=("#8d8478", "concrete"))
    else:
        np_facade(m, hall)
        parapet = [(x * 1.004, y * 1.004) for x, y in hall]
        strip(m, lifted(parapet, NP_EAVE), lifted(parapet, NP_EAVE + 1.1), lambda i: (NP_TRIM, "masonry"))
        np_portal(m)
    for ring in NP_TOWERS:
        cx = sum(p[0] for p in ring) / len(ring)
        cy = sum(p[1] for p in ring) / len(ring)
        np_tower(m, [(cx + (x - cx) * 1.03, cy + (y - cy) * 1.03) for x, y in ring])
    xs = [p[0] for p in hall]
    ys = [p[1] for p in hall]
    m.solid((min(xs), min(ys), 0.), (max(xs), max(ys), NP_EAVE + (1.1 if not m.far else 0.)))
    if not m.far:
        m.solid((-38.4, -10., 0.), (-37.9, 10., 11.5))


class Hull:
    def __init__(self, length: float, beam: float, sheer: float, waterline: float, bow_rise: float) -> None:
        self.length, self.beam, self.sheer, self.waterline, self.bow_rise = length, beam, sheer, waterline, bow_rise

    def y(self, t: float) -> float:
        return -self.length / 2 + self.length * t

    def half(self, t: float) -> float:
        stern = .9 + .1 * smoothstep(0., .12, t)
        bow = 1. if t < .5 else math.pow(max(0., 1 - math.pow((t - .5) / .5, 2.2)), .62)
        return max(.012 * self.beam, self.beam / 2 * stern * bow)

    def keel(self, t: float) -> float:
        return .6 * self.sheer * math.pow(max(0., (t - .72) / .28), 2.)

    def top(self, t: float) -> float:
        return self.sheer + self.bow_rise * math.pow(max(0., (t - .55) / .45), 2.)

    def section(self, t: float, bilge: int) -> list[Flat]:
        w, kb, zs = self.half(t), self.keel(t), self.top(t)
        chine = kb + .55 * (self.sheer - kb)
        power = 3.2 - 2. * max(0., (t - .5) / .5)
        right: list[Flat] = []
        for j in range(bilge + 1):
            theta = -math.pi / 2 + math.pi / 2 * j / bilge
            x = .96 * w * math.pow(abs(math.cos(theta)), 2 / power)
            z = kb + (chine - kb) * (1 - math.pow(abs(math.sin(theta)), 2 / power))
            right.append((x, z))
        right.append((w, zs))
        return [(-x, z) for x, z in reversed(right[1:])] + right

    def plan(self, t0: float, t1: float, count: int, inset: float) -> list[Flat]:
        ts = [t0 + (t1 - t0) * k / count for k in range(count + 1)]
        right = [(self.half(t) - inset, self.y(t)) for t in ts]
        return right + [(-x, y) for x, y in reversed(right)]


def hull_stations(m: Model, bow_dense: bool) -> list[float]:
    count = 280 if m.hero else (6 if m.far else 26)
    us = [k / count for k in range(count + 1)]
    if not bow_dense:
        return [min(.995, u) for u in us]
    return [min(.995, 1 - math.pow(1 - u, 1.35)) for u in us]


def loft_hull(m: Model, hull: Hull, look: Callable[[float, float, bool, int], Look]) -> None:
    bilge = 12 if m.hero else (1 if m.far else 4)
    ts = hull_stations(m, True)
    piece = bmesh.new()
    rings = [[piece.verts.new((x, hull.y(t), z)) for x, z in hull.section(t, bilge)] for t in ts]
    alt: dict[bmesh.types.BMFace, Look] = {}
    count = len(rings[0])
    for k in range(len(ts) - 1):
        for i in range(count):
            j = (i + 1) % count
            face = piece.faces.new((rings[k][i], rings[k][j], rings[k + 1][j], rings[k + 1][i]))
            mid = (rings[k][i].co + rings[k][j].co + rings[k + 1][i].co + rings[k + 1][j].co) / 4
            alt[face] = look(mid.y, mid.z, j == 0, k // (7 if m.hero else 1))
    for ring in (rings[0], rings[-1]):
        alt[piece.faces.new(ring)] = look(hull.y(0.), hull.sheer, False, 0)
    m.merge(piece, "#dadcd8", "paint", alt=alt, recalc=True)
    if m.far:
        return
    for side in (-1., 1.):
        rub = [(side * (hull.half(t) + .07), hull.y(t), hull.top(t) - .28) for t in ts[:-1]]
        lid = [(x, y, z + .2) for x, y, z in rub]
        strip(m, rub, lid, lambda i: ("#2b2f33", "rubber"), closed=False, inward=side < 0)


def hull_solids(m: Model, hull: Hull, pieces: int) -> None:
    for k in range(pieces):
        t0, t1 = k / pieces, (k + 1) / pieces
        w = max(hull.half(t) for t in (t0, (t0 + t1) / 2, t1)) + .1
        m.solid((-w, hull.y(t0) - .02, 0.), (w, min(hull.y(t1) + .02, hull.length / 2), max(hull.top(t0), hull.top(t1)) + .02))


def railing(m: Model, path: Sequence[Point3], height: float, spacing: float, color: str) -> None:
    for a, b in zip(path, path[1:]):
        m.solid((min(a[0], b[0]) - .05, min(a[1], b[1]) - .05, min(a[2], b[2])),
                (max(a[0], b[0]) + .05, max(a[1], b[1]) + .05, max(a[2], b[2]) + height + .05))
        span = math.dist(a, b)
        posts = max(1, round(span / spacing))
        for k in range(posts):
            p0 = lerp3(a, b, k / posts)
            if m.hero:
                tube(m, p0, (p0[0], p0[1], p0[2] + height), .025, color, "metal", 8)
            else:
                m.box((p0[0] - .03, p0[1] - .03, p0[2]), (p0[0] + .03, p0[1] + .03, p0[2] + height), color, "metal")
        for level in ((height, .45 * height) if m.hero else (height,)):
            top_a, top_b = (a[0], a[1], a[2] + level), (b[0], b[1], b[2] + level)
            if m.hero:
                tube(m, top_a, top_b, .03 if level == height else .015, color, "metal", 8)
            elif m.far:
                rod(m, top_a, top_b, .05, color, "metal")
            else:
                tube(m, top_a, top_b, .035, color, "metal", 4)


def cabin(m: Model, plan: Sequence[Flat], z0: float, z1: float, sill: float, head: float, body: str,
          glass: str, pane: float, roof: Look) -> None:
    if m.far:
        banded(m, plan, [z0, z1], [(body, "paint")], top=roof)
        return
    levels = [z0, z0 + sill, z0 + head, z1]
    looks: list[Look] = [(body, "paint"), (glass, "glass"), (body, "paint")]

    def cell(e: int, i: int, k: int) -> Look:
        if k == 1 and m.hero and i % 6 == 5:
            return body, "paint"
        return looks[k]

    banded(m, plan, levels, looks, top=roof, cols=lambda span: max(1, round(span / pane)), cell=cell)


def bench_row(m: Model, x0: float, x1: float, y: float, z: float, seat: str, frame: str) -> None:
    m.solid((x0, y - .25, z), (x1, y + .28, z + .9))
    if not m.hero:
        m.box((x0, y - .25, z), (x1, y + .25, z + .45), seat, "plastic")
        m.box((x0, y + .2, z + .45), (x1, y + .28, z + .9), seat, "plastic")
        return
    for slat in range(4):
        sy = y - .24 + slat * .12
        m.box((x0, sy, z + .42), (x1, sy + .09, z + .46), seat, "plastic", bevel=.01)
    for slat in range(3):
        sz = z + .55 + slat * .12
        m.box((x0, y + .2, sz), (x1, y + .26, sz + .09), seat, "plastic", bevel=.01)
    legs = max(2, round((x1 - x0) / 1.2) + 1)
    for k in range(legs):
        lx = x0 + .05 + (x1 - x0 - .1) * k / (legs - 1)
        m.box((lx - .025, y - .22, z), (lx + .025, y + .2, z + .42), frame, "metal")
        m.box((lx - .025, y + .2, z), (lx + .025, y + .26, z + .9), frame, "metal")


def life_ring(m: Model, x: float, y: float, z: float, side: float) -> None:
    piece_sides, segments = (8, 24) if m.hero else (3, 8)
    piece = bmesh.new()
    rings = []
    for k in range(segments):
        turn = math.tau * k / segments
        cx, cz = .3 * math.cos(turn), .3 * math.sin(turn)
        rings.append([piece.verts.new((x + side * .06 * math.sin(math.tau * j / piece_sides),
                                       y + (cx + .06 * math.cos(math.tau * j / piece_sides) * math.cos(turn)),
                                       z + cz + .06 * math.cos(math.tau * j / piece_sides) * math.sin(turn)))
                      for j in range(piece_sides)])
    alt: dict[bmesh.types.BMFace, Look] = {}
    for k in range(segments):
        a, b = rings[k], rings[(k + 1) % segments]
        for j in range(piece_sides):
            jj = (j + 1) % piece_sides
            face = piece.faces.new((a[j], b[j], b[jj], a[jj]))
            alt[face] = ("#e0532c", "rubber") if (k * 4 // segments) % 2 == 0 else ("#efefea", "rubber")
    m.merge(piece, "#e0532c", "rubber", alt=alt, recalc=True)


def helm(m: Model, y: float, z: float, body: str) -> None:
    m.solid((-1.1, y - .5, z), (1.1, y + .56, z + 1.45))
    if m.far:
        m.box((-1.1, y - .5, z), (1.1, y + .56, z + 1.45), body, "paint")
        return
    m.box((-1.1, y - .5, z), (1.1, y + .5, z + 1.0), body, "paint", bevel=.04)
    m.box((-1.05, y + .5, z + 1.0), (1.05, y + .56, z + 1.45), "#2a3842", "glass")
    m.box((-.25, y - .1, z + 1.0), (.25, y + .3, z + 1.12), "#30363b", "rubber")
    if m.hero:
        m.cylinder((0., y + .05, z + 1.3), "Y", .22, .05, "#3a3f44", "metal", 24)
        for k in range(6):
            a = math.tau * k / 6
            tube(m, (0., y + .05, z + 1.3), (.22 * math.cos(a), y + .05, z + 1.3 + .22 * math.sin(a)), .015, "#3a3f44",
                 "metal", 6)


TOUR = Hull(29.9, 8.5, 1.75, 1.0, .45)
TOUR_DECK, TOUR_TOP, TOUR_RAIL = 1.75, 4.05, 1.05
TOUR_CABIN = (.06, .72)
TOUR_WHITE, TOUR_NAVY, TOUR_GLASS, TOUR_BOTTOM = "#eceeea", "#1c3554", "#25333d", "#2a2d30"


def tour_hull_look(y: float, z: float, deck: bool, cell: int) -> Look:
    if deck:
        return "#8f918c", "concrete"
    if z < TOUR.waterline - .05:
        return TOUR_BOTTOM, "paint"
    if z < TOUR.waterline + .12:
        return "#8e2e2a", "paint"
    if TOUR.sheer - .75 < z < TOUR.sheer - .45:
        return TOUR_NAVY, "paint"
    return TOUR_WHITE, "paint"


def tour_boat(m: Model, w: float, d: float, h: float) -> None:
    loft_hull(m, TOUR, tour_hull_look)
    t0, t1 = TOUR_CABIN
    plan = TOUR.plan(t0, t1, m.seg(16, 6) if not m.far else 2, .45)
    cabin(m, plan, TOUR_DECK, TOUR_TOP - .15, .85, 2.05, TOUR_WHITE, TOUR_GLASS, .55 if m.hero else 2.2,
          ("#d9dcd8", "paint"))
    top_t0, top_t1 = .02, .76
    deck = TOUR.plan(top_t0, top_t1, m.seg(20, 6) if not m.far else 2, .08)
    banded(m, deck, [TOUR_TOP - .15, TOUR_TOP], [(TOUR_WHITE, "paint")], top=("#7d8f9a", "concrete"))
    edge = [(x, y, TOUR_TOP) for x, y in deck] + [(deck[0][0], deck[0][1], TOUR_TOP)]
    railing(m, edge, TOUR_RAIL, 1.6 if m.hero else 3.2, "#c7ccd0")
    if not m.far:
        y = TOUR.y(top_t0) + 2.2
        stop = TOUR.y(top_t1) - 3.6
        while y < stop:
            for x0, x1 in ((-3.3, -.6), (.6, 3.3)):
                bench_row(m, x0, x1, y, TOUR_TOP, "#2c4d73", "#9aa2a8")
            y += 1.05
    helm(m, TOUR.y(top_t1) - 2.2, TOUR_TOP, TOUR_WHITE)
    hull_solids(m, TOUR, 6)
    xs = [p[0] for p in plan]
    ys = [p[1] for p in plan]
    m.solid((min(xs), min(ys), TOUR_DECK), (max(xs), max(ys), TOUR_TOP))
    xs = [p[0] for p in deck]
    ys = [p[1] for p in deck]
    m.solid((min(xs) - .05, min(ys) - .05, TOUR_TOP - .15), (max(xs) + .05, max(ys) + .05, TOUR_TOP + TOUR_RAIL + .04))


def cleat(m: Model, x: float, y: float, z: float) -> None:
    m.cylinder((x, y, z + .06), "Z", .05, .12, "#9aa2a8", "metal", 12)
    m.cylinder((x, y, z + .14), "Y", .03, .34, "#9aa2a8", "metal", 12)


TAXI = Hull(21.3, 6.4, 1.6, .95, .5)
TAXI_TOP, TAXI_HOUSE, TAXI_RAIL = 3.8, 4.95, 1.0
TAXI_YELLOW, TAXI_BLACK, TAXI_GLASS = "#f2c01e", "#1d1e20", "#26323b"


def taxi_hull_look(y: float, z: float, deck: bool, cell: int) -> Look:
    if deck:
        return "#7f827f", "concrete"
    if z < TAXI.waterline - .05:
        return "#26292c", "paint"
    if z < TAXI.waterline + .1:
        return TAXI_BLACK, "paint"
    band = TAXI.sheer - .7 < z < TAXI.sheer - .3
    if band:
        row = 0 if z < TAXI.sheer - .5 else 1
        return (TAXI_BLACK, "paint") if (cell + row) % 2 == 0 else (TAXI_YELLOW, "paint")
    return TAXI_YELLOW, "paint"


def water_taxi(m: Model, w: float, d: float, h: float) -> None:
    loft_hull(m, TAXI, taxi_hull_look)
    t0, t1 = .22, .78
    plan = TAXI.plan(t0, t1, m.seg(16, 6) if not m.far else 2, .3)
    cabin(m, plan, TAXI.sheer, TAXI_TOP, .75, 1.85, TAXI_YELLOW, TAXI_GLASS, .5 if m.hero else 1.8, ("#e7e8e4", "paint"))
    house = TAXI.plan(.6, .76, m.seg(8, 3) if not m.far else 1, 1.05)
    cabin(m, house, TAXI_TOP, TAXI_HOUSE, .25, 1.0, TAXI_YELLOW, TAXI_GLASS, .45 if m.hero else 1.2, ("#e7e8e4", "paint"))
    aft = [(x, y, TAXI.top(t)) for t in [k * t0 / 4 for k in range(5)] for x, y in [(TAXI.half(t) - .08, TAXI.y(t))]]
    railing(m, aft[::-1], TAXI_RAIL, 1.4 if m.hero else 2.6, "#c7ccd0")
    railing(m, [(-x, y, z) for x, y, z in aft], TAXI_RAIL, 1.4 if m.hero else 2.6, "#c7ccd0")
    railing(m, [(-TAXI.half(0.) + .08, TAXI.y(0.) + .08, TAXI.sheer), (TAXI.half(0.) - .08, TAXI.y(0.) + .08, TAXI.sheer)],
            TAXI_RAIL, 1.4 if m.hero else 2.6, "#c7ccd0")
    bow = [(TAXI.half(t) - .08, TAXI.y(t), TAXI.top(t)) for t in (t1 + .02, .86, .93, .99)]
    railing(m, bow, TAXI_RAIL, 1.4 if m.hero else 2.6, "#c7ccd0")
    railing(m, [(-x, y, z) for x, y, z in bow], TAXI_RAIL, 1.4 if m.hero else 2.6, "#c7ccd0")
    roof_rail = [(x, y, TAXI_TOP) for x, y in TAXI.plan(t0 + .01, .58, m.seg(8, 3) if not m.far else 1, .4)]
    railing(m, roof_rail + roof_rail[:1], .9, 1.6 if m.hero else 3.2, "#c7ccd0")
    if not m.far:
        for k in range(3):
            y = TAXI.y(.05) + k * 1.1
            for x0, x1 in ((-2.6, -.4), (.4, 2.6)):
                bench_row(m, x0, x1, y, TAXI.sheer, "#2f3337", "#9aa2a8")
        mast = TAXI.y(.7)
        m.box((-.05, mast - .05, TAXI_HOUSE), (.05, mast + .05, TAXI_HOUSE + .55), "#2b2f33", "metal")
        m.box((-.4, mast - .06, TAXI_HOUSE + .4), (.4, mast + .06, TAXI_HOUSE + .48), "#2b2f33", "metal")
        for side in (-1., 1.):
            life_ring(m, side * (TAXI.half(.5) - .32), TAXI.y(.5), TAXI.sheer + 1.15, side)
        if m.hero:
            for k in range(18):
                y = TAXI.y(.24) + k * .6
                for side in (-1., 1.):
                    x = side * (TAXI.half((y + TAXI.length / 2) / TAXI.length) - .31)
                    m.box((x - .03, y - .03, TAXI.sheer + 1.85), (x + .03, y + .03, TAXI_TOP - .1), "#c7ccd0", "metal")
            for side in (-1., 1.):
                for k in range(5):
                    t = .25 + k * .1
                    m.cylinder((side * (TAXI.half(t) + .12), TAXI.y(t), TAXI.sheer - .2), "Z", .11, .6, "#1f2124",
                               "rubber", 16)
                for t in (.04, .2, .8, .95):
                    cleat(m, side * (TAXI.half(t) - .25), TAXI.y(t), TAXI.top(t))
                m.sphere((side * (TAXI.half(.66) - .3), TAXI.y(.66), TAXI_HOUSE + .08), .09,
                         "#3fae5a" if side > 0 else "#c63a32", "glow", 16)
    else:
        mast = TAXI.y(.7)
        m.box((-.4, mast - .06, TAXI_HOUSE), (.4, mast + .06, TAXI_HOUSE + .55), "#2b2f33", "metal")
    hull_solids(m, TAXI, 6)
    for ring, z0, z1 in ((plan, TAXI.sheer, TAXI_TOP + .95), (house, TAXI_TOP, TAXI_HOUSE + .55)):
        xs = [p[0] for p in ring]
        ys = [p[1] for p in ring]
        m.solid((min(xs) - .05, min(ys) - .05, z0), (max(xs) + .05, max(ys) + .05, z1))


SPECS = (
    landmark("chicago_willis_tower", (72.2, 70.5, 527.), willis, "willis_tower"),
    landmark("chicago_cloud_gate", (PLAZA_W, PLAZA_D, PLAZA_T + BEAN_MID + BEAN_UP), cloud_gate, "cloud_gate"),
    landmark("chicago_marina_city_tower", (2 * MC_TIP, 2 * MC_TIP, MC_TOP), marina_city, "marina_city_tower"),
    landmark("chicago_hancock_center", (2 * HK_BASE[0], 2 * HK_BASE[1], HK_MAST_TOP), hancock, "hancock_center"),
    landmark("chicago_aon_center", (2 * AON_H[0], 2 * AON_H[1], AON_TOP_BOX[4]), aon, "aon_center"),
    landmark("chicago_two_prudential", (2 * PRU_H[0], 2 * PRU_H[1], PRU_SPIRE_TOP), two_prudential, "two_prudential"),
    landmark("chicago_crain_building", (39.3, 46.2, 177.4), crain, "crain_building"),
    landmark("chicago_trump_tower", (77., 95.8, 423.), trump, "trump_tower"),
    landmark("chicago_st_regis", (105.9, 47.3, 349.), st_regis, "st_regis"),
    landmark("chicago_wrigley_building", (68.6, 83., WRIGLEY_TOP), wrigley, "wrigley_building"),
    landmark("chicago_tribune_tower", (30.1, 31.7, TRIBUNE_TOP), tribune, "tribune_tower"),
    landmark("chicago_board_of_trade", (63.6, 121.2, CBOT_TOP), cbot, "board_of_trade"),
    landmark("chicago_bascule_bridge", (2 * (BRIDGEHOUSE_AT[0] + BRIDGEHOUSE / 2 + .35), 2 * (BRIDGE_GAP + BRIDGE_PIER),
                                        BRIDGE_DECK + 14.6),
             bascule_bridge, "bascule_bridge"),
    landmark("chicago_bascule_leaf_south", (2 * BRIDGE_HALF_W, LEAF_LEN + LEAF_TAIL, LEAF_DEPTH + 1.33), bascule_leaf,
             "bascule_leaf_south"),
    landmark("chicago_bascule_leaf_north", (2 * BRIDGE_HALF_W, LEAF_LEN + LEAF_TAIL, LEAF_DEPTH + 1.33),
             bascule_leaf_north, "bascule_leaf_north"),
    landmark("chicago_l_track", (2 * L_HALF_W + .24, 2 * L_BAY, L_GIRDER_Z[1] + 1.05), l_track, "l_track"),
    landmark("chicago_l_station", (2 * (L_HALF_W + .15 + L_PLATFORM_W + L_STAIR_W), L_STATION_LEN, L_CANOPY_Z + .25),
             l_station, "l_station"),
    landmark("chicago_l_stair_head", STAIR_SIZE, stair_head, "l_stair_head", source=stair_source()),
    landmark("chicago_l_car", (2 * CAR_HALF_W, 2 * CAR_END, CAR_TOP), l_car, "l_car"),
    landmark("chicago_centennial_wheel_stand", (2 * CW_LEG_BASE_X + 2.2, 2 * CW_LEG_BASE_Y + 2.2, CW_HUB + 1.0),
             wheel_stand, "wheel_stand"),
    landmark("chicago_centennial_wheel", (2 * CW_FLANGE_X + .24, 2 * (CW_RIM + CW_TUBE), 2 * (CW_RIM + CW_TUBE)),
             centennial_wheel, "wheel", category="dressing"),
    landmark("chicago_centennial_gondola", (2.6, 2.68, 3.13), gondola, "gondola", category="dressing"),
    landmark("chicago_pritzker_pavilion", (95., 49., PRITZKER_CREST), pritzker_pavilion, "pritzker_pavilion"),
    landmark("chicago_pritzker_trellis", (103., 175., 16.3), trellis, "pritzker_trellis"),
    landmark("chicago_crown_fountain_tower", (CROWN_W + .5, CROWN_D + .5, CROWN_H + .1), crown_tower, "crown_tower"),
    landmark("chicago_buckingham_fountain", (85.5, 86., 7.62), buckingham, "buckingham"),
    landmark("chicago_buckingham_jets", (40., 40., 46.), buckingham_jets, "buckingham_jets", category="dressing"),
    landmark("chicago_navy_pier_headhouse", (76.2, 86.4, NP_TOWER_TOP + 6.3), navy_pier_headhouse, "navy_pier_headhouse"),
    landmark("chicago_tour_boat", (TOUR.beam + .2, TOUR.length, TOUR_TOP + TOUR_RAIL + .05), tour_boat, "tour_boat"),
    landmark("chicago_water_taxi", (TAXI.beam + .3, TAXI.length, TAXI_HOUSE + .55), water_taxi, "water_taxi"),
)
