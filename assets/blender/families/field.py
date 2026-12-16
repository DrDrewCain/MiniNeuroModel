"""Portable inspection quadcopter, pines, deciduous canopy, stone and outdoor gear."""
from __future__ import annotations

import math
import random

import bmesh
from mathutils import Vector

from families.workshop import torus
from terrain_land import WIDTH, DEPTH, rim
from minimac_kit import BLACK, INK, RUBBER, ZINC, Model, Spec, shade


def quad(m: Model, w: float, d: float, h: float) -> None:
    shell, mint, amber = "#edf2eb", "#41d7bb", "#e99932"
    vertical = Vector((0., 0., 1.))
    m.box((-.19, -.103, .13), (.19, .103, .227), INK, "plastic", .026)
    m.box((-.178, -.1, .211), (.157, .1, .269), shell, "plastic", .022)
    m.box((.065, -.098, .267), (.094, .098, .271), mint, "glow")
    m.cylinder((.115, 0., .109), "Z", .052, .057, BLACK, "plastic", m.seg(48, 12), bevel=.006)
    for i, r in enumerate((.041, .034, .026)):
        m.cylinder((.115, 0., .08 - i * .006), "Z", r, .008, (ZINC, INK, "#196d88")[i], "metal", m.seg(48, 12))
    for k in range(7):
        x = -.145 + .022 * k
        m.box((x, -.061, .268), (x + .01, .061, .272), BLACK, "plastic", m.pick(.001, 0.))
    for sy in (-1, 1):
        m.rod((-.17, sy * .116, .01), (.17, sy * .116, .01), .01, RUBBER, "rubber")
        for sx in (-1, 1):
            x, y = sx * .228, sy * .228
            m.rod((.102 * sx, .08 * sy, .152), (.135 * sx, .116 * sy, .01), .011, INK, "plastic")
            m.rod((.058 * sx, .045 * sy, .18), (x, y, .185), .029, shell, "plastic", m.seg(16, 8))
            m.cylinder((x, y, .201), "Z", .043, .095, INK, "metal", m.seg(48, 12), bevel=m.pick(.004, 0.))
            m.cylinder((x, y, .224), "Z", .044, .013, mint if sx > 0 else amber, "glow", m.seg(32, 12))
            torus(m, (x, y, .257), vertical, .173, .008, "#28343c", "plastic", m.seg(150, 32), m.seg(18, 5))
            for k in range(3):
                t = sx * sy * .5 + k * math.tau / 3
                m.rod((x, y, .16), (x + .173 * math.cos(t), y + .173 * math.sin(t), .255), .005,
                      "#526474", "metal", m.seg(14, 5))
            m.cylinder((x, y, .26), "Z", .019, .026, ZINC, "metal", m.seg(32, 8))
            if m.hero:
                for k in range(12):
                    a = k * math.tau / 12
                    m.bolt(Vector((x + .032 * math.cos(a), y + .032 * math.sin(a), .248)), vertical, size=.42)
                for k in range(3):
                    m.bolt(Vector((sx * (.025 + k * .05), sy * .078, .269)), vertical, size=.5)
    m.solid((-.4, -.4, 0.), (.4, .4, .272))


def tree(m: Model, w: float, d: float, h: float, pine: bool = True) -> None:
    rng = random.Random(132 if pine else 187)
    m.cylinder((0., 0., h * .37), "Z", .18, h * .74, "#774933", "wood", m.seg(14, 8), top=.067)
    if pine:
        for k, paint in enumerate(("#194a41", "#22634c", "#397952", "#659757")):
            z = h * (.15 + .17 * k)
            m.cylinder((0., 0., z + h * .17), "Z", w * (.5 - .074 * k), h * .34, paint, "foliage",
                       9 if m.far else m.seg(14, 9), top=.023)
    else:
        for k in range(9):
            a = k * 2.4
            r = .74 if k < 6 else .29
            tip = (.9 * r * math.cos(a), .9 * r * math.sin(a), h * (.56 + k * .028))
            m.rod((0., 0., h * .27), tip, .068, "#845635", "wood", 7)
            m.sphere(tip, .66, ("#719345", "#98b952", "#dfac41")[k % 3], "foliage", m.seg(24, 9))
    if m.hero:
        for k in range(75):
            z = rng.uniform(h * .25, h * .84)
            a = k * 2.4
            r = (1. - z / h) * w * .55 if pine else rng.uniform(.46, 1.)
            if not pine:
                z = rng.uniform(h * .55, h * .82)
            tip = (r * math.cos(a), r * math.sin(a), z)
            m.rod((0., 0., z + .08), tip, .024, "#694b33", "wood", 6)
            m.sphere(tip, rng.uniform(.08, .19), "#377657" if pine else "#9fba58", "foliage", 9, .68)


def rock(m: Model, w: float, d: float, h: float) -> None:
    for i, (x, y, r) in enumerate(((0., 0., .69), (-.52, -.45, .32), (.56, .35, .27), (-.35, .53, .24))):
        m.sphere((x, y, r * .54), r, ("#727a75", "#8e9082", "#a4a899", "#747970")[i], "concrete",
                 m.seg(13, 7), squash=.69)


def cache(m: Model, w: float, d: float, h: float) -> None:
    m.cylinder((0., 0., h / 2 - .01), "Z", .48, h - .02, "#775438", "wood", m.seg(26, 12), top=.43)
    m.cylinder((0., 0., h - .019), "Z", .41, .038, "#deb57b", "wood", m.seg(30, 12))
    for k in range(12):
        a = k * math.tau / 12
        m.rod((.47 * math.cos(a), .47 * math.sin(a), .04), (.407 * math.cos(a), .407 * math.sin(a), h - .045),
              .027, shade("#825432", .83 + .1 * (k % 3)), "wood", 6)


def river_valley(m: Model, w: float, d: float, h: float) -> None:
    """A walkable meadow split by a meandering stream. Ground at local Z=0."""
    rng = random.Random(41)
    segments = m.seg(116, 58)
    strips = ("#73934b", "#86a85a", "#94b464", "#adc66e", "#bfc96e", "#e1c27e",
              "#77c8b1", "#239ea6", "#237f95", "#36afb2", "#88cbb5", "#dec58a",
              "#adbf65", "#9bb95b", "#89ac54", "#7fa451", "#76974f")
    prev: list[tuple[float, float, float]] = []
    for row in range(segments + 1):
        y = d * (row / segments - .5)
        center = 1.65 * math.sin(y * .39) + .8 * math.cos(y * .55)
        width = 1.44 + .37 * math.cos(y * .68)
        points = []
        for i, factor in enumerate((-1., -.81, -.64, -.48, -.29, -.13, -.10, -.08, -.04,
                                     .04, .08, .10, .13, .29, .48, .64, .81, 1.)):
            if .13 >= abs(factor):
                x = center + factor * width * 10
                z = -.09 if abs(factor) < .1 else 0.
            else:
                x = factor * w / 2 + (rng.uniform(-.55, .55) if abs(factor) < 1 else 0.)
                z = rng.uniform(-.042, -.006)
            points.append((x, y, z))
        if prev:
            for i, color in enumerate(strips):
                piece = bmesh.new()
                verts = [piece.verts.new(p) for p in (prev[i], prev[i+1], points[i+1], points[i])]
                piece.faces.new(verts[:3])
                piece.faces.new((verts[0], verts[2], verts[3]))
                m.merge(piece, shade(color, rng.uniform(.955, 1.04)), "paint" if 6 <= i <= 10 else "foliage",
                        recalc=False)
        prev = points
    m.box((-w/2, -d/2, -1.1), (w/2, d/2, -.1), "#775437", "wood", .055)
    m.box((-w/2+.12, -d/2+.12, -1.55), (w/2-.12, d/2-.12, -1.05), "#484b46", "concrete", .14)
    rim(m, w, d, "meadow")
    for k in range(m.seg(195, 65)):
        y = rng.uniform(-d/2+.32, d/2-.32)
        x = 1.65 * math.sin(.39*y) + .8 * math.cos(.55*y) + rng.uniform(-.75, .75)
        m.box((x, y, -.087), (x+.047, y+rng.uniform(.07, .29), -.083), "#a7e2d1", "paint")


SPECS = (
    Spec("river_valley", "dressing", "field", (WIDTH, DEPTH, 1.55), river_valley, family="meadow", solid=False,
         far_budget=900),
    Spec("survey_quad", "robot", "field", (.82, .82, .28), quad, family="quadrotor", variant="survey"),
    Spec("field_pine", "dressing", "field", (2.8, 2.8, 4.6), tree, family="evergreen", solid=False),
    Spec("field_aspen", "dressing", "field", (2.8, 2.8, 3.7), tree, family="deciduous", solid=False,
         options=(("pine", False),)),
    Spec("field_stone", "dressing", "field", (1.8, 1.8, .9), rock, family="stone", solid=False),
    Spec("field_stump", "dressing", "field", (1., 1., .56), cache, family="stump", solid=False),
)
