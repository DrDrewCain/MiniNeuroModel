"""Delivery vehicles in the sizes used by the yard generator."""
from __future__ import annotations

import math
from mathutils import Matrix, Vector

from minimac_kit import BLACK, INK, RUBBER, ZINC, Model, Spec, shade


def delivery(m: Model, w: float, d: float, h: float, paint: str, cargo: str, tandem: bool = False) -> None:
    a, b = w / 2, d / 2
    van = w < 6.
    cab = 1.85 if van else 2.35
    split = a - cab
    cap = h - .07 if van else h * .81
    rail = .57 if van else .94
    radius = .33 if van else .48
    bev = m.pick(.045, .014)
    m.box((-a + .04, -.68, rail - .28), (a - .05, .68, rail), INK, "metal", bev)
    m.box((-a + .04, -b + .04, rail), (split - .04, b - .04, h - .012), cargo, "paint", bev)
    m.box((split, -b + .065, rail - .12), (a - .04, b - .065, cap), paint, "paint", bev)
    m.box((a - .065, -b + .14, cap * .62), (a - .025, b - .14, cap - .16), "#223e4c", "glass", bev)
    m.box((a - .09, -.53, rail + .03), (a - .025, .53, cap * .57), BLACK, "plastic", bev)
    for side in (-1, 1):
        x = side * (a - .065)
        m.box((x - .06, -b + .03, rail - .22), (x + .06, b - .03, rail - .01), INK, "plastic", bev)
        y = side * (b - .07)
        m.box((split + .13, y - .025, cap * .62), (a - .2, y + .025, cap - .16), "#223e4c", "glass", bev)
        m.box((split + .1, y - .04, cap * .54), (split + .4, y + .04, cap * .57), BLACK, "plastic", .009)
        for z in (rail, h - .09):
            m.box((-a + .03, y - .049, z), (split - .03, y + .049, z + .065), ZINC, "metal", .006)
        for k in range(1, int(w - cab) + 1):
            xx = -a + k * (w - cab) / (int(w - cab) + 1)
            m.box((xx - .026, y - .043, rail), (xx + .026, y + .043, h - .03), shade(cargo, .85), "paint", .008)
        for front in (-1, 1):
            xx = front * (a - .04)
            yy = side * (b - .26)
            m.box((xx - .034, yy - .14, rail + .04), (xx + .034, yy + .14, rail + .16),
                  "#f9edb8" if front > 0 else "#d24b24", "glass", .02)
        axles = [a - cab * .49, -a + w * .22]
        if tandem:
            axles.append(axles[-1] + 1.19)
        for axle in axles:
            center = (axle, side * (b - .16), radius)
            m.cylinder(center, "Y", radius, .29, RUBBER, "rubber", m.seg(56, 16), bevel=bev)
            m.cylinder((axle, side * (b - .035), radius), "Y", radius * .6, .052, ZINC, "metal",
                       m.seg(48, 12), bevel=.009)
            m.cylinder((axle, side * (b - .017), radius), "Y", radius * .24, .031, INK, "metal", m.seg(32, 10))
            if m.hero:
                for k in range(9):
                    angle = k * math.tau / 9
                    hub = Vector((axle + .4 * radius * math.cos(angle), side * (b - .009),
                                  radius + .4 * radius * math.sin(angle)))
                    m.bolt(hub, Vector((0., side, 0.)))
                for k in range(36):
                    transform = (Matrix.Translation(center) @ Matrix.Rotation(k * math.tau / 36, 4, "Y")
                                 @ Matrix.Translation((0., 0., radius - .007)))
                    m.block((radius * .115, .224, .013), transform, "#262d30", "rubber", .004)
        if m.hero:
            for z in (rail + .032, h - .057):
                for k in range(int((w - cab) / .24)):
                    xx = -a + .16 + k * .24
                    m.bolt(Vector((xx, side * (b - .021), z)), Vector((0., side, 0.)))
    for k in range(10):
        z = rail + .05 + k * (.57 * cap - rail - .09) / 10
        m.box((a - .03, -.49, z), (a - .015, .49, z + .015), ZINC, "metal", m.pick(.004, 0.))
    for k in range(18):
        z = rail + .11 + k * (h - rail - .24) / 18
        m.box((-a + .02, -b + .15, z), (-a + .045, b - .15, z + .022), ZINC, "metal", m.pick(.005, 0.))
    m.solid((-a, -b, 0.), (a, b, h))


SPECS = (
    Spec("vehicle_van", "structure", "yard", (5.2, 2., 2.4), delivery, "vehicle", "delivery", "panel",
         options=(("paint", "#1e7e83"), ("cargo", "#e3ece9"))),
    Spec("vehicle_truck", "structure", "yard", (9., 2.6, 3.8), delivery, "vehicle", "delivery", "box",
         options=(("paint", "#ebb041"), ("cargo", "#487ba3"))),
    Spec("vehicle_long", "structure", "yard", (12., 2.6, 4.), delivery, "vehicle", "delivery", "tandem",
         options=(("paint", "#498cc3"), ("cargo", "#cbd5d6"), ("tandem", True))),
)
