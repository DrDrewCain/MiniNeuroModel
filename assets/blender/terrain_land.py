"""Land beyond the survey boundary and the Beacon Isles shoreline."""
from math import cos, sin, tau
from random import Random

import bmesh
from minimac_kit import Model, shade

WIDTH, DEPTH = 90., 72.
# (X, Z, radius X, radius Z) in the same north-down coordinates as the simulator.
ISLANDS = (
    (0, 0, 8.5, 19), (14.3, 0, 6.5, 17), (-25, -18, 12.4, 10.3),
    (-30, 9, 11, 13.5), (-14, 26, 12, 6), (7, 27, 7.7, 6.2),
    (32, 19, 9.8, 14), (32, -10, 9, 11), (19, -27, 12.2, 6.7),
    (-6, -29, 10, 6), (-43, -5, 3, 6),
)


def band(m: Model, inner: list, outer: list, color: str, rng: Random) -> None:
    """Stitch two closed, counter-clockwise contours, sharing every boundary."""
    strip = bmesh.new()
    a, b = [[strip.verts.new(p) for p in row] for row in (inner, outer)]
    tones = {}
    for j in range(len(a)):
        for triple in ((a[j-1], b[j-1], b[j]), (a[j-1], b[j], a[j])):
            face = strip.faces.new(triple)
            tones[face] = (shade(color, rng.choice((.90, .97, 1., 1.05))), "fabric")
    m.merge(strip, color, "fabric", alt=tones, recalc=False)


def rim(m: Model, w: float, d: float, kind: str) -> None:
    """Faceted hills start outside the navigable area, with an uneven skyline."""
    if m.far:
        return
    rng = Random(713)
    colors = {
        "desert": ("#b95736", "#e58b4e", "#aa4630", "#f2b567", "#9e4939", "#dc7748"),
        "forest": ("#203e4c", "#354767", "#41305e", "#4c437b", "#214058", "#47527e"),
        "meadow": ("#799e4f", "#557f49", "#416849", "#668055", "#375346", "#76826a"),
        "farm": ("#91a257", "#819055", "#627d48", "#91a967", "#526746", "#728a52"),
    }[kind]
    n = m.seg(46, 19)
    corners = [(-w/2, -d/2), (w/2, -d/2), (w/2, d/2), (-w/2, d/2)]
    border = []
    for j, (x, y) in enumerate(corners):
        u, v = corners[(j+1) % 4]
        border.extend([(x+(u-x)*i/n, y+(v-y)*i/n) for i in range(n)])
    profile = [(.92 + .28*sin(i*.49) + .18*cos(i*1.18) + rng.uniform(-.07, .07)) for i in range(4*n)]
    previous = [(x, y, -.18) for x, y in border]
    for k, (distance, elevation) in enumerate(((.035, .25), (.12, 2), (.16, 4.4), (.28, 4.7), (.44, 8), (.57, 7.5))):
        contour = []
        for i, (x, y) in enumerate(border):
            height = elevation * profile[i] * (.45 if kind == "farm" else 1.)
            radius = 1 + distance * (.66 + profile[i]*.4) + rng.uniform(-.014, .014)
            contour.append((x*radius, y*radius, height))
        band(m, previous, contour, colors[k], rng)
        previous = contour


def archipelago(m: Model, w: float, d: float, h: float) -> None:
    rng = Random(436)
    m.box((-w*.85, -d*.85, -.42), (w*.85, d*.85, -.21), "#126483", "fabric")
    rings = [(1.14, -.18, "#238eaa"), (1.05, -.145, "#46bcbd"), (.97, -.11, "#81ded0"),
             (.92, -.064, "#f9e5b1"), (.8, -.025, "#d8ca7b"), (.68, -.014, "#84ad56")]
    if m.far:
        rings = rings[1::2]
    n = 8 if m.far else m.seg(54, 19)
    for i, (x, z, rx, rz) in enumerate(ISLANDS):
        angles = [j*tau/n for j in range(n)]
        outline = [(cos(a)*rx*r, sin(a)*rz*r) for a in angles
                   for r in [1 + .041*cos(a*5+i) + .043*sin(a*3+i*2) + .025*cos(a*9)]]
        inner: list[tuple[float, float, float]] = []
        for ratio, level, tone in reversed(rings):
            contour = [(x+u*ratio, -z+v*ratio, level) for u, v in outline]
            if inner:
                band(m, inner, contour, tone, rng)
            else:
                face = bmesh.new()
                middle = face.verts.new((x, -z, -.005))
                vs = [face.verts.new(p) for p in contour]
                for j in range(n):
                    face.faces.new((middle, vs[j-1], vs[j]))
                m.merge(face, "#74a15a", "fabric", recalc=False)
            inner = contour
    if not m.far:
        foam = bmesh.new()
        for _ in range(530):
            x, y = rng.uniform(-w*.71, w*.71), rng.uniform(-d*.69, d*.69)
            if any(((x-cx)/rx)**2 + ((y+cz)/rz)**2 < 1.15 for cx, cz, rx, rz in ISLANDS):
                continue
            r = rng.uniform(.15, .93)
            foam.faces.new([foam.verts.new(p) for p in ((x,y,-.16),(x+r,y+.04,-.16),(x+r*.7,y+.09,-.16))])
        m.merge(foam, "#a8ede6", "fabric", recalc=False)
