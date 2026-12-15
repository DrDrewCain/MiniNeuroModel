"""Blender terrain and landmarks for autonomous field surveys. Coordinates are metres."""

from __future__ import annotations

from math import cos, sin, tau
import json
from pathlib import Path
from random import Random

import bmesh
from minimac_kit import Model, Spec, shade

DARK, CREAM, RED, WOOD = "#203449", "#fff3d3", "#da622d", "#945632"


def landscape(m: Model, w: float, d: float, h: float, coast: bool = False) -> None:
    """Faceted shoals or sandstone flats with a winding track."""
    rng = Random(784 if coast else 619)
    if coast:
        palette = [
            "#196e93",
            "#1493ad",
            "#2ab8c3",
            "#57dad0",
            "#9ee6d4",
            "#f9e1a7",
            "#f5ce84",
            "#d7c96e",
            "#94bb6a",
            "#71ae6c",
            "#669f63",
            "#97bb6a",
            "#fae1a8",
        ]
        cuts = [-18, -15, -13, -11, -9, -7.5, -6.7, -5.6, -4, -2, 1, 4, 6, 7.5]
        m.box((-55.0, -50.0, -0.34), (55.0, 50.0, -0.17), "#147491", "fabric")
    else:
        palette = [
            "#b65539",
            "#cd6439",
            "#d87947",
            "#ed9650",
            "#ebaa60",
            "#eb994b",
            "#e9ad65",
            "#f2bd79",
            "#ffcf87",
            "#efab5a",
            "#ed9c48",
            "#e2934b",
            "#bf5b37",
        ]
        cuts = [-18, -15, -12, -9, -6, -4, -2.4, -1.4, -0.91, 0.91, 1.4, 4, 9, 18]
        m.box((-45.0, -40.0, -0.4), (45.0, 40.0, -0.15), "#d47849", "fabric")
    rows = 12 if m.far else m.seg(67, 32)
    previous: list[tuple[float, float, float]] = []
    for row in range(rows + 1):
        y = d * (row / rows - 0.5)
        meander = (
            0.62 * sin(y * 0.62) + 0.31 * cos(y * 1.4)
            if coast
            else 1.2 * sin(y * 0.43) + 0.56 * cos(y * 0.67)
        )
        points = []
        for i, cut in enumerate(cuts):
            x = cut if not i else cut + meander + rng.uniform(-0.16, 0.16)
            z = (-0.11 if i < 5 else -0.02) if coast else rng.uniform(-0.085, -0.01)
            points.append((x, y, z))
        if previous:
            for i, color in enumerate(palette):
                piece = bmesh.new()
                v = [piece.verts.new(p) for p in (previous[i], previous[i + 1], points[i + 1], points[i])]
                piece.faces.new(v[:3])
                piece.faces.new((v[0], v[2], v[3]))
                m.merge(piece, shade(color, rng.uniform(0.95, 1.045)), "fabric", recalc=False)
        previous = points
    if coast:
        # A second reef opposite the main island.
        for radius, z, tone in [
            (1.0, -0.081, "#58d6d0"),
            (0.88, -0.053, "#ffe3a4"),
            (0.74, -0.018, "#97bc65"),
        ]:
            m.prism(
                [(14 + 6.8 * radius * cos(i * tau / 18), 16 * radius * sin(i * tau / 18)) for i in range(18)],
                -0.16,
                z,
                tone,
                "fabric",
            )
    for i in range(12 if m.far else 115):
        if coast:
            x = rng.choice([rng.uniform(-17.9, -9.1), rng.uniform(7.6, 9.1)])
            y = rng.uniform(-13.0, 13.0)
            m.box((x, y, -0.105), (x + rng.uniform(0.15, 0.64), y + 0.042, -0.092), "#d7fff9", "fabric")
        else:
            x, y = rng.uniform(-17, 17), rng.uniform(-13, 13)
            m.cylinder((x, y, 0.012), "Z", rng.uniform(0.03, 0.18), 0.092, "#b76b41", "masonry", 5, top=0.023)


def mesa(m: Model, w: float, d: float, h: float) -> None:
    for r, base, top, k, color in [
        (1.0, 0.0, 0.16, 0.84, "#ab4835"),
        (0.85, 0.16, 0.28, 0.73, "#db7643"),
        (0.73, 0.28, 0.68, 0.68, "#ba5036"),
        (0.69, 0.68, 0.82, 0.61, "#e0803e"),
        (0.68, 0.82, 0.95, 0.7, "#963f32"),
        (0.71, 0.95, 1.0, 0.65, "#f7ae5f"),
    ]:
        m.cylinder(
            (0.0, 0.0, (base + top) * h / 2),
            "Z",
            r * w / 2,
            (top - base) * h,
            color,
            "masonry",
            8,
            top=k * w / 2,
        )
    for i in range(5):
        a = i * 2.4
        m.cylinder(
            (w * 0.34 * cos(a), w * 0.34 * sin(a), 0.18 * h),
            "Z",
            0.12 * w,
            0.36 * h,
            "#cd613c",
            "masonry",
            6,
            top=0.08 * w,
        )


def cactus(m: Model, w: float, d: float, h: float) -> None:
    for x, z, r in [(0.0, h - 0.14, 0.19), (-0.58, h * 0.78, 0.13), (0.55, h * 0.64, 0.135)]:
        base = 0.0 if not x else z - 0.61
        if x:
            m.rod((0.0, 0.0, base), (x, 0.0, base + 0.09), r, "#328865", "foliage")
        m.cylinder((x, 0.0, (z + base) / 2), "Z", r, z - base, "#3c9466", "foliage", 9)
        m.sphere((x, 0.0, z), r, "#7eb65e", "foliage", 8, 0.65)
    for i in range(4):
        m.sphere((0.12 * cos(i * 1.6), 0.12 * sin(i * 1.6), h - 0.05), 0.05, "#ff7e4f", "foliage", 6)


def palm(m: Model, w: float, d: float, h: float) -> None:
    for i in range(10):
        m.cylinder(
            (0.0, 0.0, 0.15 + i * 0.30),
            "Z",
            0.17 - i * 0.006,
            0.31,
            shade(WOOD, 0.85 + 0.14 * (i % 2)),
            "wood",
            9,
            top=0.15 - i * 0.006,
        )
    for i in range(11):
        a = i * tau / 11
        piece = bmesh.new()
        rows = []
        for r, b, z in [
            (0.0, 0.05, 2.94),
            (0.61, 0.26, 3.27 + 0.11 * (i % 3)),
            (1.23, 0.2, 3.03),
            (1.6, 0.012, 2.59 - 0.14 * (i % 3)),
        ]:
            rows.append(
                [
                    piece.verts.new(
                        (r * cos(a) - k * b * sin(a), r * sin(a) + k * b * cos(a), z - 0.13 * abs(k))
                    )
                    for k in [-1, 0, 1]
                ]
            )
        for left, right in zip(rows, rows[1:]):
            for j in range(2):
                piece.faces.new((left[j], right[j], right[j + 1], left[j + 1]))
        bmesh.ops.solidify(piece, geom=list(piece.faces), thickness=0.025)
        m.merge(piece, ("#197f59", "#70b640", "#399c59")[i % 3], "foliage")
    for i in range(3):
        m.sphere((0.17 * cos(i * 2.1), 0.17 * sin(i * 2.1), 2.82), 0.16, "#dc9137", "wood", 8)


def lighthouse(m: Model, w: float, d: float, h: float) -> None:
    for i in range(5):
        m.cylinder(
            (0.0, 0.0, 0.49 + i * 0.98),
            "Z",
            1.12 - 0.09 * i,
            0.98,
            CREAM if i % 2 == 0 else RED,
            "paint",
            18,
            top=1.03 - 0.09 * i,
        )
        m.box(
            (-0.13, -1.13 + 0.09 * i, 0.28 + i * 0.98),
            (0.13, -0.88 + 0.09 * i, 0.72 + i * 0.98),
            DARK,
            "glass",
        )
    for z, r, t, c in [
        (4.97, 1.18, 0.14, DARK),
        (5.16, 0.7, 0.26, RED),
        (5.64, 0.59, 0.72, "#ffd361"),
        (6.05, 0.77, 0.10, DARK),
    ]:
        m.cylinder((0.0, 0.0, z), "Z", r, t, c, "glow" if z == 5.64 else "paint", 18)
    for i in range(12):
        a = i * tau / 12
        m.rod(
            (0.59 * cos(a), 0.59 * sin(a), 5.29), (0.59 * cos(a), 0.59 * sin(a), 6.03), 0.033, DARK, "metal"
        )
        m.rod((1.1 * cos(a), 1.1 * sin(a), 5.0), (1.1 * cos(a), 1.1 * sin(a), 5.52), 0.028, CREAM, "paint")
        b = a + tau / 12
        m.rod((1.1 * cos(a), 1.1 * sin(a), 5.51), (1.1 * cos(b), 1.1 * sin(b), 5.51), 0.028, CREAM, "paint")
    m.cylinder((0.0, 0.0, 6.36), "Z", 0.87, 0.54, RED, "paint", 18, top=0.14)
    m.cylinder((0.0, 0.0, 6.75), "Z", 0.05, 0.36, DARK, "metal")


def shelter(m: Model, w: float, d: float, h: float, tent: bool = False) -> None:
    x, y = w * 0.45, d * 0.45
    base = 0.08 if tent else h * 0.62
    m.box((-x, -y, 0.0), (x, y, base), WOOD if tent else "#bc7748", "wood", 0.025)
    m.prism([(-x, base), (x, base), (0.0, h - 0.12)], -y, y, "#ec8b25" if tent else WOOD, "fabric", "Y")
    for sign in [-1, 1]:
        m.prism(
            [(0.0, h - 0.13), (sign * w / 2, base - 0.08), (sign * w / 2, base + 0.055), (0.0, h)],
            -d / 2,
            d / 2,
            "#ffa528" if tent else "#2c6271",
            "fabric" if tent else "paint",
            "Y",
        )
        for k in range(7):
            v = d * (k / 7 - 0.45)
            m.rod(
                (0.0, v, h - 0.01),
                (sign * (w / 2 - 0.025), v, base + 0.042),
                0.028,
                "#ffe686" if tent else "#447f82",
                "paint",
                6,
            )
    if tent:
        m.prism([(-0.54, 0.065), (0.54, 0.065), (0.0, 1.27)], -y - 0.026, -y + 0.04, DARK, "fabric", "Y")
        return
    m.box((-0.36, -y - 0.04, 0.0), (0.36, -y + 0.04, 1.65), DARK, "wood")
    for sign in [-1, 1]:
        a = sign * 1.04
        m.box((a - 0.34, -y - 0.04, 0.83), (a + 0.34, -y + 0.04, 1.51), "#ffbf61", "glow")
        m.box((a - 0.036, -y - 0.071, 0.78), (a + 0.036, -y, 1.53), WOOD, "wood")
        for j in range(7):
            z = 0.12 + 0.26 * j
            m.box((sign * x - 0.031, -y, z), (sign * x + 0.031, y, z + 0.025), WOOD, "wood")
    m.box((0.73, 0.48, 1.9), (1.09, 0.89, h - 0.025), "#b14b34", "masonry")


def crossing(m: Model, w: float, d: float, h: float) -> None:
    for i in range(32):
        x = w * (i / 32 - 0.5)
        m.box(
            (x, -d * 0.48, 0.31),
            (x + w / 32 - 0.014, d * 0.48, 0.41),
            shade("#be834f", 0.91 + 0.07 * (i % 3)),
            "wood",
        )
    for sign in [-1, 1]:
        for i in range(7):
            x = (w - 0.24) * (i / 6 - 0.5)
            m.box((x - 0.067, sign * 0.86 - 0.068, 0.0), (x + 0.067, sign * 0.86 + 0.068, h), WOOD, "wood")
        for z in (0.68, 1.02):
            m.box((-w / 2, sign * 0.86 - 0.04, z), (w / 2, sign * 0.86 + 0.04, z + 0.07), "#eab774", "wood")


def cutter(m: Model, w: float, d: float, h: float) -> None:
    hull = [(-1.78, -0.68), (0.86, -0.68), (1.94, 0.0), (0.86, 0.68), (-1.78, 0.68)]
    for z, c in [(0.0, DARK), (0.15, RED), (0.30, CREAM)]:
        m.prism(hull, z, z + 0.15, c, "paint", bevel=0.022)
    m.box((-1.23, -0.57, 0.45), (0.36, 0.57, 1.27), CREAM, "paint")
    m.box((-1.24, -0.585, 0.85), (0.38, 0.585, 1.22), "#205068", "glass")
    m.box((-1.36, -0.67, 1.24), (0.46, 0.67, 1.35), RED, "paint")
    m.cylinder((-0.64, 0.0, 1.68), "Z", 0.035, 0.66, CREAM, "metal")
    m.rod((-0.63, -0.45, 1.81), (-0.63, 0.45, 1.81), 0.045, CREAM, "paint")
    for side in [-1, 1]:
        for x in (-1.45, -0.73, 0.27):
            m.cylinder((x, 0.694 * side, 0.3), "Y", 0.201, 0.115, DARK, "rubber", 12)
            m.cylinder((x, 0.694 * side, 0.3), "Y", 0.093, 0.12, RED, "paint", 12)


def solar(m: Model, w: float, d: float, h: float) -> None:
    for x in (-1.15, 1.15):
        m.box((x - 0.05, -0.07, 0.0), (x + 0.05, 0.07, 1.0), DARK, "metal")
    m.prism([(-1.0, 0.36), (1.0, 1.27), (1.0, 1.36), (-1.0, 0.45)], -1.8, 1.8, "#c0e3eb", "metal", "X")
    for i in range(8):
        x = -1.78 + 0.447 * i
        for j in range(5):
            y = -0.99 + j * 0.396
            z = 0.92 + 0.455 * y
            m.prism(
                [(y, z), (y + 0.38, z + 0.173), (y + 0.38, z + 0.21), (y, z + 0.037)],
                x,
                x + 0.425,
                ("#153370", "#214987", "#295687")[(i * 3 + j) % 3],
                "glass",
                "X",
            )


def observatory(m: Model, w: float, d: float, h: float) -> None:
    m.cylinder((0.0, 0.0, 0.95), "Z", 2.0, 1.9, CREAM, "paint", 20)
    for z, c in [(0.22, RED), (1.77, DARK)]:
        m.cylinder((0.0, 0.0, z), "Z", 2.06, 0.23, c, "paint", 20)
    m.sphere((0.0, 0.0, 1.93), 1.92, "#e4ecff", "paint", m.seg(48, 20))
    for i in range(10):
        a = i * 0.157
        m.prism(
            [
                (1.91 * cos(a) + 0.02, 1.93 + 1.91 * sin(a)),
                (1.98 * cos(a), 1.93 + 1.98 * sin(a)),
                (1.98 * cos(a + 0.157), 1.93 + 1.98 * sin(a + 0.157)),
                (1.9 * cos(a + 0.157), 1.93 + 1.9 * sin(a + 0.157)),
            ],
            -0.37,
            0.37,
            DARK,
            "metal",
            "X",
        )
    m.rod((0.0, 0.72, 2.64), (0.0, 1.96, 3.98), 0.31, DARK, "metal", 16)
    m.rod((0.0, 1.85, 3.86), (0.0, 2.04, 4.06), 0.37, "#4899af", "glass", 16)


def biome_floor(m: Model, w: float, d: float, h: float, forest: bool = False) -> None:
    rng = Random(234)
    palette = (
        ("#193443", "#235049", "#304957", "#332957", "#344165", "#1a3e42")
        if forest
        else ("#909350", "#e1ab46", "#817b44", "#b99554", "#ccb464", "#848653")
    )
    m.box((-38.0, -30.0, -0.3), (38.0, 30.0, -0.08), palette[0], "fabric")
    for sign in (-1, 1):
        for i in range(7):
            y = (i - 3) * 4.3
            m.box(
                (1.55 if sign > 0 else -18.0, y - 2.15, -0.1),
                (18.0 if sign > 0 else -1.55, y + 2.15, -0.04),
                palette[(i + sign) % 6],
                "fabric",
            )
            if not forest and not m.far:
                for k in range(10):
                    py = y - 2.0 + 0.42 * k
                    m.box(
                        (2.0 if sign > 0 else -18.0, py, -0.04),
                        (18.0 if sign > 0 else -2.0, py + 0.06, -0.028),
                        shade(palette[(i + sign) % 6], 0.8),
                        "fabric",
                    )
    path = "#503b6a" if forest else "#9e8058"
    m.box((-1.56, -17.0, -0.12), (1.56, 17.0, -0.03), path, "fabric")
    if not forest:
        for sign in [-1, 1]:
            x = sign * 0.82
            m.box((x - 0.11, -16.0, -0.03), (x + 0.11, 16.0, -0.022), "#735a44", "fabric")
    for k in range(15 if m.far else (120 if forest else 66)):
        x, y = rng.uniform(-18.0, 18.0), rng.uniform(-14.0, 14.0)
        r = rng.uniform(0.4, 2.6) if forest else rng.uniform(0.09, 0.56)
        m.cylinder(
            (x, y, -0.037),
            "Z",
            r,
            0.056,
            rng.choice(palette) if forest else "#665442",
            "fabric",
            7,
            top=r * 0.88,
        )


def silk(m: Model, w: float, d: float, h: float) -> None:
    for sign in (-1, 1):
        m.rod((sign * 1.76, 0.0, 0.0), (sign * 1.92, 0.0, 3.96), 0.103, "#514550", "wood")

    def pos(i: int, r: float):
        a = tau * i / 12
        return (r * cos(a), 0.12 * sin(3 * a) * r, 2.0 + r * sin(a))

    for i in range(12):
        m.rod((0.0, 0.0, 2.0), pos(i, 1.87), 0.018, "#acc9ef", "fabric", 5)
        for radius in (0.43, 0.76, 1.1, 1.45, 1.79):
            m.rod(pos(i, radius), pos(i + 1, radius), 0.014, "#ccceff", "fabric", 5)
    for x in [-1.83, 1.83]:
        for z in [0.17, 3.83]:
            m.rod((x, 0.0, z), (x * 0.65, 0.0, 2.0 + (z - 2.0) * 0.67), 0.023, "#dfdafc", "fabric", 5)


def spider(m: Model, w: float, d: float, h: float) -> None:
    m.sphere((0.0, 0.24, 0.49), 0.48, "#311c4c", "fabric", 14, 0.84)
    m.sphere((0.0, -0.35, 0.41), 0.32, "#130f2b", "fabric", 12)
    for i in range(4):
        y = 0.38 - i * 0.22
        dx = 1.06 - 0.075 * abs(i - 1.5)
        for sign in (-1, 1):
            knee = (sign * dx * 0.77, y * 1.71, 0.67 + 0.081 * (i % 2))
            m.rod((sign * 0.15, y, 0.4), knee, 0.07, "#76599f", "fabric", 6)
            m.rod(knee, (sign * dx, y * 2.25, 0.04), 0.049, "#1c102d", "fabric", 6)
    for sign in (-1, 1):
        m.sphere((0.12 * sign, -0.606, 0.5), 0.076, "#ff8350", "glow", 8)
        m.rod((0.18 * sign, 0.34, 0.85), (0.0, -0.01, 0.85), 0.044, "#ff704d", "glow", 6)


def mushrooms(m: Model, w: float, d: float, h: float) -> None:
    for x, y, r, c in [
        (-0.41, 0.0, 0.48, "#7ddde9"),
        (0.38, 0.44, 0.33, "#b098ff"),
        (0.4, -0.39, 0.27, "#ffcbc9"),
    ]:
        m.cylinder((x, y, r), "Z", r * 0.24, 2 * r, "#d6b8db", "fabric", 8, top=0.065)
        m.cylinder((x, y, 2 * r), "Z", r, 0.085, c, "glow", 11)
        m.cylinder((x, y, 2.37 * r), "Z", r, r * 0.79, "#6354bb", "fabric", 11, top=0.08)


def ruin(m: Model, w: float, d: float, h: float) -> None:
    rng = Random(145)
    m.box((-2.15, -1.65, 0.0), (2.15, 1.65, 0.16), "#817972", "concrete")
    for side in [-1, 1]:
        for i in range(8):
            x = -1.96 + i * 0.49
            for j in range(rng.randint(2, 8)):
                if j in (2, 3, 4) and i in (1, 2, 5, 6):
                    continue
                m.box(
                    (x, side * 1.45 - 0.095, 0.16 + j * 0.32),
                    (x + 0.482, side * 1.45 + 0.095, 0.47 + j * 0.32),
                    rng.choice(("#ad7454", "#c48d65", "#885747")),
                    "masonry",
                )
        m.prism(
            [(-1.4, 0.16), (1.4, 0.16), (1.4, 1.96), (0.0, 2.95), (-1.4, 1.54)],
            side * 1.94 - 0.08,
            side * 1.94 + 0.08,
            "#968c7a",
            "concrete",
            "X",
        )
    for x in [-1.93, -1.22, 1.94]:
        m.rod((x, 0.0, 2.99), (x, 1.66, 1.92), 0.088, "#4b4037", "wood", 6)
    m.prism([(-0.14, 3.05), (1.67, 1.88), (1.67, 2.0), (-0.14, 3.17)], -2.06, -0.9, "#586160", "metal", "X")
    for i in range(31):
        m.sphere(
            (rng.uniform(-1.79, 1.79), rng.uniform(-1.23, 1.23), 0.26),
            rng.uniform(0.08, 0.26),
            rng.choice(("#805542", "#605449", "#a69e8f")),
            "masonry",
            6,
            0.65,
        )


def hollow(m: Model, w: float, d: float, h: float) -> None:
    for r, z, tone in [(1.48, 0.09, "#775839"), (1.14, 0.13, "#493d30"), (0.83, 0.15, "#302b23")]:
        m.cylinder((0.0, 0.0, z * 0.5), "Z", r, z, tone, "masonry", 13, top=0.91 * r)
    for i in range(15):
        a = tau * i / 15
        m.sphere((1.22 * cos(a), 1.22 * sin(a), 0.12), 0.19 + 0.05 * (i % 3), "#685844", "concrete", 7, 0.68)


def synevyr(m: Model, w: float, d: float, h: float) -> None:
    """Adapted from OpenStreetMap relation 5951607 and paths, ODbL 1.0.

    The local coordinates already include the diorama scale and projection.
    Shoreline, island and trails are mapped. Grades and water colours are art.
    """
    data = json.loads((Path(__file__).resolve().parents[1] / "synevyr.json").read_text())
    m.box((-27.0, -22.0, -0.44), (27.0, 22.0, -0.096), "#739953", "fabric")
    for key, factor, top, color in (
        ("shore", 1.04, -0.082, "#c9c490"),
        ("shore", 1.0, -0.065, "#55c2ab"),
        ("shore", 0.945, -0.052, "#239b9e"),
        ("shore", 0.83, -0.04, "#107790"),
        ("island", 1.0, -0.012, "#a5c056"),
    ):
        vertices = data[key][:: 3 if m.far else 1]
        m.prism([(x * factor, -z * factor) for x, z in vertices], -0.11, top, color, "fabric")
    if not m.far:
        for path in data["paths"]:
            for (x, z), (u, v) in zip(path, path[1:]):
                length = ((x - u) ** 2 + (z - v) ** 2) ** 0.5
                if length < 0.001:
                    continue
                a, b = (z - v) * 0.053 / length, (x - u) * 0.053 / length
                piece = bmesh.new()
                points = [(x + a, -z + b), (x - a, -z - b), (u - a, -v - b), (u + a, -v + b)]
                face = piece.faces.new([piece.verts.new((px, py, -0.09)) for px, py in points])
                face.normal_update()
                if face.normal.z < 0:
                    face.normal_flip()
                m.merge(piece, "#d7bc76", "fabric", recalc=False)


def street(m: Model, w: float, d: float, h: float) -> None:
    m.box((-30.0, -26.0, -0.33), (30.0, 26.0, -0.093), "#838b8c", "concrete")
    for axis in (0, 1):

        def paving(x, y, a, b, level, color):
            low = (x, y) if axis == 0 else (y, x)
            high = (x + a, y + b) if axis == 0 else (y + b, x + a)
            m.box((*low, level - 0.026), (*high, level), color, "fabric")

        paving(-2.3, -25.0, 4.6, 50.0, -0.056 + axis * 0.001, "#49525f")
        for sign in [-1, 1]:
            for k in [-1, 1]:
                paving(sign * 2.35 - 0.09, 3.0 if k == 1 else -21.0, 0.18, 18.0, 0.013, "#ebe5cb")
            for j in range(14):
                if j in (6, 7):
                    continue
                paving(0.045 * sign - 0.015, 2.25 * (j - 7) + 0.1, 0.03, 1.81, -0.039, "#f6c659")
            for i in range(8):
                paving(-1.95 + i * 0.51, sign * 3.35 - 0.37, 0.26, 0.74, -0.027, "#f7f3de")
    for i in range(8):
        for j in range(6):
            x = (i - 4) * 4.1 + (2.5 if i >= 4 else -2.5)
            y = (j - 3) * 4.0 + (2.5 if j >= 3 else -2.5)
            m.box(
                (x, y, -0.09),
                (x + 4.07, y + 3.97, -0.014),
                shade("#c0b9ae", 0.97 + 0.02 * ((i * 3 + j) % 4)),
                "concrete",
            )


def city_block(m: Model, w: float, d: float, h: float, style: str = "brick") -> None:
    glass = style == "glass"
    x, y = w * 0.455, d * 0.455
    color = {"glass": "#27516b", "brick": "#ac543e", "stone": "#e2cb9e", "shop": "#9dcbbe"}[style]
    m.box((-x, -y, 0.0), (x, y, h - 0.34), color, "paint" if glass else "masonry", 0.022)
    levels = int(h / 1.36)
    for row in range(levels):
        low = (h - 0.34) / levels * row
        m.box(
            (-x - 0.05, -y - 0.05, low),
            (x + 0.05, y + 0.05, low + 0.08),
            DARK if glass else "#edd9b6",
            "concrete",
        )
        for side in [-1, 1]:
            for k in range(4):
                a = (k - 1.5) * x * 0.47
                b = (k - 1.5) * y * 0.47
                sx, sy = x * (0.215 if glass else 0.15), y * (0.215 if glass else 0.15)
                tone = "#ffd684" if (k + 3 * row + side) % 8 == 0 else ("#6599af" if glass else "#244251")
                m.box(
                    (a - sx, side * y - 0.027, low + 0.18),
                    (a + sx, side * y + 0.027, low + 1.01),
                    tone,
                    "glass",
                )
                m.box(
                    (side * x - 0.027, b - sy, low + 0.18),
                    (side * x + 0.027, b + sy, low + 1.01),
                    tone,
                    "glass",
                )
    m.box((-x - 0.09, -y - 0.09, h - 0.34), (x + 0.09, y + 0.09, h - 0.23), "#dcd7c8", "concrete")
    m.box((-x + 0.06, -y + 0.06, h - 0.23), (x - 0.06, y - 0.06, h - 0.2), "#657178", "metal")
    for i in range(3):
        u = i * 0.82 - 0.96
        m.box((u, -0.92, h - 0.20), (u + 0.63, -0.29, h - 0.034), "#acbfc5", "metal")
        m.cylinder((u + 0.31, -0.61, h - 0.021), "Z", 0.23, 0.03, DARK, "metal", 12)
    if not glass:
        for i in range(10):
            u = -x + i * 2 * x / 10
            m.box((u, -d * 0.5, 1.11), (u + 2 * x / 10, -y + 0.02, 1.26), CREAM if i % 2 else RED, "fabric")
    m.box((-0.34, -y - 0.05, 0.0), (0.34, -y + 0.03, 1.09), DARK, "metal")


def tower(m: Model, w: float, d: float, h: float, style: str) -> None:
    """Different silhouettes and roof profiles visible from the fleet view."""
    skin, frame, roof, profile = {
        "copper": ("#385468", "#c88c60", "#4c6965", [(4, 1.), (6, .84), (4, .66)]),
        "limestone": ("#456370", "#e0cba4", "#b1aca1", [(3, 1.), (6, .92), (2, .73)]),
        "night": ("#253747", "#506273", "#43515e", [(3, 1.), (9, .78), (5, .56)]),
        "terrace": ("#416678", "#e2ded4", "#759a68", [(4, 1.), (3, .8), (2, .58)]),
        "silver": ("#53899d", "#aac7d0", "#a3b4ba", [(2, 1.), (13, .89)]),
    }[style]
    floor = (h - .85) / sum(n for n, _ in profile)
    z = 0.
    for n, fraction in profile:
        x, y = w * .476 * fraction, d * .476 * fraction
        top = z + floor * n
        m.box((-x, -y, z), (x, y, top), skin, "glass")
        for i in range(n):
            lo = z + floor * i
            m.box((-x-.04, -y-.04, lo), (x+.04, y+.04, lo+floor*.18), frame, "metal")
            if not m.far:
                for side in (-1, 1):
                    u = ((i * 3 + side * 2) % 8 - 3.5) * x / 4
                    hue = "#ffda93" if (i + side) % 5 == 0 else shade(skin, 1.27)
                    m.box((u-.088*x, side*y-.016, lo+floor*.24),
                          (u+.088*x, side*y+.016, lo+floor*.92), hue, "glass")
        for j in range(9):
            u = (j-4)*.245
            for side in (-1, 1):
                m.box((x*u-.024, y*side-.036, z), (x*u+.024, y*side+.036, top), frame, "metal")
                m.box((x*side-.036, y*u-.024, z), (x*side+.036, y*u+.024, top), frame, "metal")
        m.box((-x-.055, -y-.055, top-.104), (x+.055, y+.055, top), frame, "concrete")
        m.box((-x+.04, -y+.04, top), (x-.04, y-.04, top+.024), roof, "paint")
        z = top
    if style == "night":
        m.box((-.84, -.83, z), (.84, .83, z+.28), DARK, "metal")
        for sign in (-1, 1):
            m.cylinder((sign*.46, 0., z+.55), "Z", .04, .57, CREAM, "metal", 8)
    elif style in ("terrace", "copper"):
        m.box((-.61, -.6, z), (.6, .6, z+.6), frame, "concrete")
        m.box((-.66, -.65, z+.6), (.65, .65, z+.67), roof, "metal")
        for j in range(5):
            m.box((-.56, -.51+j*.22, z+.67), (.56, -.33+j*.22, z+.71), "#1c455f", "glass")
    else:
        m.box((-.84, -.77, z), (.33, .77, z+.52), roof, "metal")
        for j in range(4):
            m.box((.44, -.95+j*.5, z), (1.1, -.55+j*.5, z+.23), frame, "metal")
            m.cylinder((.78, -.75+j*.5, z+.24), "Z", .16, .028, DARK, "metal", 10)
    m.box((-.43, -d*.5, 0.), (.43, -d*.47, .83), DARK, "metal")
    m.box((-.67, -d*.5, .83), (.67, -d*.45, .9), frame, "metal")


def field(name, size, build, **options):
    return Spec(
        name,
        "dressing",
        "field",
        size,
        build,
        solid=False,
        family="expedition",
        dirt=0.03,
        options=tuple(options.items()),
        far_budget=900,
    )


SPECS = (
    *(field("city_" + style, (5.0, 5.0, 12.0), tower, style=style)
      for style in ("copper", "limestone", "night", "terrace", "silver")),
    field("street_grid", (36.0, 28.0, 0.4), street),
    field("city_glass", (4.6, 4.4, 8.6), city_block, style="glass"),
    field("city_brick", (4.6, 4.4, 5.8), city_block),
    field("city_stone", (4.6, 4.4, 4.6), city_block, style="stone"),
    field("city_shop", (4.6, 4.4, 3.1), city_block, style="shop"),
    field("lake_synevyr", (36.0, 28.0, 0.44), synevyr),
    field("silk_forest", (36.0, 28.0, 0.4), biome_floor, forest=True),
    field("golden_fields", (36.0, 28.0, 0.4), biome_floor),
    field("silk_web", (4.2, 0.7, 4.0), silk),
    field("orb_weaver", (2.2, 2.0, 1.0), spider),
    field("violet_caps", (1.9, 1.9, 1.4), mushrooms),
    field("farm_ruin", (4.4, 3.5, 3.3), ruin),
    field("earth_hollow", (3.1, 3.1, 0.4), hollow),
    field("sandstone_basin", (36.0, 28.0, 0.4), landscape),
    field("island_sound", (36.0, 28.0, 0.4), landscape, coast=True),
    field("mesa", (5.0, 5.0, 4.8), mesa),
    field("saguaro", (1.6, 1.6, 2.7), cactus),
    field("fan_palm", (3.4, 3.4, 3.6), palm),
    field("lighthouse", (2.5, 2.5, 7.0), lighthouse),
    field("ranger_cabin", (3.8, 3.4, 3.1), shelter),
    field("camp_tent", (2.6, 2.8, 1.7), shelter, tent=True),
    field("timber_bridge", (9.0, 2.0, 1.2), crossing),
    field("harbour_boat", (4.0, 1.6, 2.1), cutter),
    field("solar_array", (3.6, 2.0, 1.5), solar),
    field("observatory", (4.4, 4.8, 4.4), observatory),
)
