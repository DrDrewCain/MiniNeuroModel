"""Top-down pictures of generated robot sites, with today's 10 by 8 m floor drawn beside them for scale."""
from __future__ import annotations

import argparse
import importlib.util
import json
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

from src.continual.robot_sites import KINDS, SIZES, Site, build

TODAY = (10., 8.)
TAG_COLOURS = {"wall": "#3b3f47", "column": "#111111", "rack": "#2f6fb3", "pallet": "#c98a3c", "crate": "#a0662b",
               "tote_stack": "#e0a030", "locker": "#6c7a89", "bench": "#5f9e6e", "machine": "#2e7d5b",
               "cabinet": "#7d6b91", "desk": "#9b7bb8", "container": "#c0504d", "vehicle": "#d9822b",
               "fence": "#8a8f73", "barrier": "#e8c547", "door_frame": "#000000"}
ZONE_COLOURS = {"racking": "#e9f0fa", "staging": "#fdf1dc", "loading_bay": "#fbd9b0", "workshop": "#e8f6ec",
                "cell": "#d8efdf", "offices": "#f3ebfa", "room": "#ebe0f6", "corridor": "#fafafa",
                "yard": "#efefe2", "parking": "#e6e6d2"}


@dataclass(frozen=True)
class Mark:
    shape: str
    points: tuple[tuple[float, float], ...]
    fill: str = ""
    outline: str = ""
    width: int = 1
    text: str = ""


def marks(site: Site) -> tuple[list[Mark], float, float]:
    x0, x1, z0, z1 = site.extent
    found = [Mark("rect", ((x0, z0), (x1, z1)), fill="#ffffff")]
    for zone in site.zones:
        a, b, c, d = zone.rect
        found.append(Mark("rect", ((a, c), (b, d)), fill=ZONE_COLOURS.get(zone.kind, "#f4f4f4")))
    for a, b in site.edges:
        found.append(Mark("line", (site.waypoints[a], site.waypoints[b]), outline="#b9c2cc"))
    for (x, z, w, d, _), tag in zip(site.boxes, site.tags, strict=True):
        found.append(Mark("rect", ((x - w / 2, z - d / 2), (x + w / 2, z + d / 2)), fill=TAG_COLOURS[tag]))
    for x, z, width, axis in site.doors:
        ends = ((x - width / 2, z), (x + width / 2, z)) if axis == "x" else ((x, z - width / 2), (x, z + width / 2))
        found.append(Mark("line", ends, outline="#18a558", width=4))
    for x, z in site.waypoints:
        found.append(Mark("dot", ((x, z),), fill="#7a8794"))
    for x, z in site.goals[1:]:
        found.append(Mark("ring", ((x, z),), outline="#f28c28", width=3))
    dock_x, dock_z = site.goals[0]
    found.append(Mark("ring", ((dock_x, dock_z),), outline="#d62728", width=5))
    found.append(Mark("text", ((dock_x + .6, dock_z - .6),), text="dock", fill="#d62728"))
    sx, sz, yaw = site.start
    found.append(Mark("start", ((sx, sz), (yaw, 0.)), fill="#1f9e3a"))
    found.append(Mark("text", ((sx + .6, sz - .6),), text="start", fill="#1f9e3a"))
    left = x1 + 4
    found.append(Mark("rect", ((left, z0), (left + TODAY[0], z0 + TODAY[1])), fill="#f4f4f4", outline="#3b3f47",
                      width=2))
    found.append(Mark("text", ((left, z0 + TODAY[1] + .8),), text="today: 10 x 8 m", fill="#3b3f47"))
    bar = 10. if x1 - x0 < 60 else 20.
    found.append(Mark("line", ((x0, z1 + 2), (x0 + bar, z1 + 2)), outline="#111111", width=4))
    found.append(Mark("text", ((x0, z1 + 2.6),), text=f"{bar:.0f} m", fill="#111111"))
    counts = Counter(site.tags)
    title = (f"{site.kind} · {site.size} · seed {site.seed} · {x1 - x0:.0f} x {z1 - z0:.0f} m · {len(site.boxes)} boxes "
             f"({', '.join(f'{tag} {n}' for tag, n in sorted(counts.items()))})")
    found.append(Mark("text", ((x0, z0 - 2.4),), text=title, fill="#111111"))
    return found, left + TODAY[0] + 2, z1 + 5


def frame(site: Site) -> tuple[float, float, float, int, int]:
    x0, x1, z0, z1 = site.extent
    width_m = x1 - x0 + 4 + TODAY[0] + 4
    scale = max(6., min(40., 1600 / width_m))
    origin_x, origin_z = x0 - 2, z0 - 4
    return scale, origin_x, origin_z, round(width_m * scale), round((z1 - z0 + 9) * scale)


def render_png(site: Site, path: Path) -> None:
    from PIL import Image, ImageDraw

    scale, ox, oz, width, height = frame(site)
    image = Image.new("RGB", (width, height), "#ffffff")
    draw = ImageDraw.Draw(image)

    def px(point: tuple[float, float]) -> tuple[float, float]:
        return (point[0] - ox) * scale, (point[1] - oz) * scale

    for mark in marks(site)[0]:
        if mark.shape == "rect":
            (a, c), (b, d) = px(mark.points[0]), px(mark.points[1])
            draw.rectangle((a, c, max(a, b - 1), max(c, d - 1)), fill=mark.fill or None,
                           outline=mark.outline or None, width=mark.width)
        elif mark.shape == "line":
            draw.line([px(p) for p in mark.points], fill=mark.outline, width=mark.width)
        elif mark.shape == "dot":
            x, z = px(mark.points[0])
            draw.ellipse((x - 2, z - 2, x + 2, z + 2), fill=mark.fill)
        elif mark.shape == "ring":
            x, z = px(mark.points[0])
            r = max(6., .42 * scale)
            draw.ellipse((x - r, z - r, x + r, z + r), outline=mark.outline, width=mark.width)
        elif mark.shape == "start":
            draw.polygon([px(p) for p in arrow(mark)], fill=mark.fill)
        else:
            draw.text(px(mark.points[0]), mark.text, fill=mark.fill)
    image.save(path, optimize=True)


def arrow(mark: Mark) -> list[tuple[float, float]]:
    import math

    (x, z), (yaw, _) = mark.points
    c, s = math.cos(yaw), math.sin(yaw)
    return [(x + c * .9, z + s * .9), (x - c * .5 - s * .5, z - s * .5 + c * .5), (x - c * .5 + s * .5, z - s * .5 - c * .5)]


def render_svg(site: Site, path: Path) -> None:
    scale, ox, oz, width, height = frame(site)

    def px(point: tuple[float, float]) -> str:
        return f"{(point[0] - ox) * scale:.1f},{(point[1] - oz) * scale:.1f}"

    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" font-family="sans-serif" '
             f'font-size="12"><rect width="{width}" height="{height}" fill="#ffffff"/>']
    for mark in marks(site)[0]:
        if mark.shape == "rect":
            (a, c), (b, d) = mark.points
            stroke = f' stroke="{mark.outline}" stroke-width="{mark.width}"' if mark.outline else ""
            parts.append(f'<rect x="{(a - ox) * scale:.1f}" y="{(c - oz) * scale:.1f}" width="{(b - a) * scale:.1f}" '
                         f'height="{(d - c) * scale:.1f}" fill="{mark.fill or "none"}"{stroke}/>')
        elif mark.shape == "line":
            parts.append(f'<polyline points="{" ".join(px(p) for p in mark.points)}" fill="none" '
                         f'stroke="{mark.outline}" stroke-width="{mark.width}"/>')
        elif mark.shape == "dot":
            x, z = px(mark.points[0]).split(",")
            parts.append(f'<circle cx="{x}" cy="{z}" r="2" fill="{mark.fill}"/>')
        elif mark.shape == "ring":
            x, z = px(mark.points[0]).split(",")
            parts.append(f'<circle cx="{x}" cy="{z}" r="{max(6., .42 * scale):.1f}" fill="none" '
                         f'stroke="{mark.outline}" stroke-width="{mark.width}"/>')
        elif mark.shape == "start":
            parts.append(f'<polygon points="{" ".join(px(p) for p in arrow(mark))}" fill="{mark.fill}"/>')
        else:
            x, z = px(mark.points[0]).split(",")
            text = mark.text.replace("&", "&amp;").replace("<", "&lt;")
            parts.append(f'<text x="{x}" y="{z}" fill="{mark.fill}">{text}</text>')
    parts.append("</svg>")
    path.write_text("\n".join(parts) + "\n")


def has_pillow() -> bool:
    return importlib.util.find_spec("PIL") is not None


def write(site: Site, folder: Path, stem: str) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    picture = folder / f"{stem}.{'png' if has_pillow() else 'svg'}"
    (render_png if has_pillow() else render_svg)(site, picture)
    (folder / f"{stem}.json").write_text(json.dumps(site.to_json(), separators=(",", ":")) + "\n")
    return picture


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kind", choices=KINDS, action="append")
    parser.add_argument("--size", action="append")
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    for kind in args.kind or KINDS:
        for size in args.size or list(SIZES):
            site = build(kind, args.seed, size)
            picture = write(site, args.output, f"{kind}-{size}-seed{args.seed}")
            print(picture, len(site.boxes), "boxes", picture.stat().st_size // 1024, "KB", flush=True)


if __name__ == "__main__":
    main()
