from __future__ import annotations

import argparse
import gzip
import json
import math
from collections.abc import Sequence
from pathlib import Path

import matplotlib
import numpy as np

matplotlib.use("Agg")

import matplotlib.pyplot as plt
from matplotlib import colormaps
from matplotlib.axes import Axes
from matplotlib.collections import LineCollection, PatchCollection
from matplotlib.colors import Normalize
from matplotlib.patches import PathPatch
from matplotlib.path import Path as Outline

ROOT = Path(__file__).resolve().parents[1]
LAYERS = ROOT / "assets" / "cities"
PREVIEWS = ROOT.parents[1] / "bench-runs" / "edge-live-20261213" / "sites" / "cities"
LAND = "#f3efe6"
WATER = "#8cbfe6"
GREEN = {"wood": "#9cc78a", "scrub": "#b7cf98", "cemetery": "#b9d1ad", "pitch": "#a9d8a0"}
SURFACE = {"pier": "#d9c7a7", "bridge": "#cfcac0", "plaza": "#e2ded5"}
ROAD = {"motorway": 1.0, "trunk": 1.0, "primary": 0.9, "secondary": 0.85, "tertiary": 0.8}
Point = tuple[float, float]
Json = dict[str, object]

plt.rcParams["font.family"] = ["Arial Unicode MS", "DejaVu Sans"]


def decode(values: object) -> list[Point]:
    numbers = [v for v in values if isinstance(v, int)] if isinstance(values, list) else []
    points: list[Point] = []
    x = z = 0
    for k in range(0, len(numbers) - 1, 2):
        x += numbers[k]
        z += numbers[k + 1]
        points.append((x / 10, -z / 10))
    return points


def records(area: Json, key: str) -> list[Json]:
    values = area.get(key)
    return [v for v in values if isinstance(v, dict)] if isinstance(values, list) else []


def outline_path(geometry: object) -> Outline | None:
    rings = [decode(r) for r in geometry] if isinstance(geometry, list) else []
    rings = [r for r in rings if len(r) >= 3]
    if not rings:
        return None
    vertices: list[Point] = []
    codes: list[int] = []
    for ring in rings:
        vertices += [*ring, ring[0]]
        codes += [int(Outline.MOVETO)] + [int(Outline.LINETO)] * (len(ring) - 1) + [int(Outline.CLOSEPOLY)]
    return Outline(vertices, codes)


def fill(axes: Axes, area: Json, key: str, colour: dict[str, str] | str, z: float, alpha: float = 1.0) -> None:
    patches, colours = [], []
    for item in records(area, key):
        path = outline_path(item.get("g"))
        if path is None:
            continue
        patches.append(PathPatch(path))
        colours.append(colour if isinstance(colour, str) else colour.get(str(item.get("k")), "#bfe0a5"))
    if patches:
        axes.add_collection(PatchCollection(patches, facecolors=colours, edgecolors="none", zorder=z, alpha=alpha))


def strokes(axes: Axes, items: Sequence[Json], scale: float, colour: str, z: float, style: str = "solid",
            minimum: float = 0.2) -> None:
    segments = [decode(i.get("g")) for i in items]
    widths = [max(minimum, float(w) * scale) if isinstance(w := i.get("w", 1), (int, float)) else minimum for i in items]
    if segments:
        axes.add_collection(LineCollection(segments, linewidths=widths, colors=colour, zorder=z, linestyles=style,
                                           capstyle="round"))


def heights(area: Json) -> tuple[list[PathPatch], list[float]]:
    solids = [b for b in records(area, "buildings") if not b.get("skip")] + records(area, "parts")
    solids.sort(key=lambda b: float(h) if isinstance(h := b.get("h", 0), (int, float)) else 0.0)
    patches, values = [], []
    for item in solids:
        path = outline_path(item.get("g"))
        height = item.get("h", 0)
        if path is not None and isinstance(height, (int, float)):
            patches.append(PathPatch(path))
            values.append(float(height))
    return patches, values


def buildings(axes: Axes, area: Json) -> None:
    patches, values = heights(area)
    if not patches:
        return
    norm = Normalize(vmin=0, vmax=max(60.0, min(450.0, max(values))))
    colours = colormaps["magma_r"](np.asarray(norm(values), dtype=np.float64) * 0.85 + 0.1)
    axes.add_collection(PatchCollection(patches, facecolors=colours, edgecolors="#00000030", linewidths=0.15, zorder=6))


def label_name(item: Json) -> str:
    english, local = item.get("ne"), item.get("n")
    return str(english) if isinstance(english, str) and english else str(local or "")


def landmarks(axes: Axes, area: Json, limit: int) -> None:
    ranked = sorted(records(area, "landmarks"), key=lambda l: ("wd" not in l, l.get("k") == "tower", -float(
        h if isinstance(h := l.get("h", 0), (int, float)) else 0)))
    placed: list[Point] = []
    for item in ranked:
        p = item.get("p")
        if not isinstance(p, list) or len(p) != 2:
            continue
        point = (float(p[0]), -float(p[1]))
        if any(math.dist(point, q) < 120 for q in placed):
            continue
        placed.append(point)
        axes.plot(*point, marker="o", markersize=2.5, color="#1b1b1b", zorder=9)
        axes.annotate(label_name(item), point, xytext=(3, 3), textcoords="offset points", fontsize=5.5, zorder=10,
                      color="#111111", bbox={"boxstyle": "round,pad=0.15", "fc": "#ffffffb0", "ec": "none"})
        if len(placed) >= limit:
            break


def rails(axes: Axes, area: Json, scale: float) -> None:
    rail = records(area, "rail")
    tunnels = [r for r in rail if r.get("t")]
    lifted = [r for r in rail if r.get("e")]
    ground = [r for r in rail if not r.get("t") and not r.get("e")]
    strokes(axes, [{**r, "w": 3} for r in tunnels], scale, "#77777760", 7, "dashed")
    strokes(axes, [{**r, "w": 3} for r in ground], scale, "#3b3b3b", 7)
    strokes(axes, [{**r, "w": 5} for r in lifted], scale, "#c0262d", 8)
    stations = records(area, "stations")
    xs = [float(p[0]) for s in stations if isinstance(p := s.get("p"), list)]
    ys = [-float(p[1]) for s in stations if isinstance(p := s.get("p"), list)]
    axes.scatter(xs, ys, s=7, c="#c0262d", edgecolors="white", linewidths=0.4, zorder=8.5)


def extent(area: Json) -> tuple[float, float, float, float]:
    box = area.get("box")
    values = [float(v) for v in box if isinstance(v, (int, float))] if isinstance(box, list) else []
    return (values[0], values[1], values[2], values[3]) if len(values) == 4 else (-1.0, -1.0, 1.0, 1.0)


def draw_area(axes: Axes, area: Json, points_per_metre: float, labels: int) -> None:
    outline = outline_path([area.get("outline")])
    if outline is not None:
        axes.add_patch(PathPatch(outline, facecolor=LAND, edgecolor="#555555", linestyle="--", linewidth=0.6, zorder=0))
    fill(axes, area, "green", GREEN, 1)
    fill(axes, area, "water", WATER, 2)
    fill(axes, area, "surfaces", SURFACE, 3)
    strokes(axes, records(area, "waterways"), points_per_metre * 0.3, "#6fa8d8", 2.5)
    strokes(axes, records(area, "paths"), points_per_metre * 0.5, "#c9c2b4", 3.5, minimum=0.15)
    roads = records(area, "roads")
    strokes(axes, [r for r in roads if r.get("t")], points_per_metre, "#d8d2c6", 4, "dotted")
    strokes(axes, [r for r in roads if not r.get("t")], points_per_metre, "#ffffff", 4.5)
    strokes(axes, [r for r in roads if not r.get("t") and r.get("c") in ROAD], points_per_metre, "#f2c879", 4.6)
    rails(axes, area, points_per_metre)
    trees = area.get("trees")
    if isinstance(trees, list) and trees:
        axes.scatter([t[0] for t in trees], [-t[1] for t in trees], s=0.6, c="#4f8f3a", zorder=5, linewidths=0)
    buildings(axes, area)
    landmarks(axes, area, labels)
    west, north, east, south = extent(area)
    axes.set_xlim(west - 30, east + 30)
    axes.set_ylim(-south - 30, -north + 30)
    axes.set_aspect("equal")
    axes.set_facecolor("#d9d9d9")
    stats = area.get("stats") if isinstance(area.get("stats"), dict) else {}
    assert isinstance(stats, dict)
    axes.set_title(f"{area.get('name')}  ·  {stats.get('buildings')} buildings, {stats.get('parts')} parts, "
                   f"{stats.get('water')} water, {stats.get('railTrackKm')} rail km, wet {stats.get('buildingsInWater')}",
                   fontsize=8)
    axes.tick_params(labelsize=6)


def render(layer: Json, out: Path) -> None:
    areas = records(layer, "areas")
    widths = [extent(a)[2] - extent(a)[0] for a in areas]
    depths = [extent(a)[3] - extent(a)[1] for a in areas]
    inches_per_metre = 11.0 / max(max(depths), 1.0)
    figure, axes_list = plt.subplots(1, len(areas), squeeze=False, width_ratios=widths,
                                     figsize=(max(8.0, sum(widths) * inches_per_metre + 1.5 * len(areas)), 12.5))
    for axes, area in zip(axes_list[0], areas):
        draw_area(axes, area, inches_per_metre * 72, 45 if len(areas) == 1 else 30)
    figure.suptitle(f"{layer.get('name')} ({layer.get('slug')})   © OpenStreetMap contributors, ODbL 1.0   "
                    f"x east, north up, metres from each area centre", fontsize=10)
    figure.tight_layout(rect=(0, 0, 1, 0.965))
    out.parent.mkdir(parents=True, exist_ok=True)
    figure.savefig(out, dpi=170)
    plt.close(figure)


def main() -> None:
    parser = argparse.ArgumentParser(description="Draw top-down previews of minimac.city.v1 layers")
    parser.add_argument("slugs", nargs="*")
    parser.add_argument("--layers", type=Path, default=LAYERS)
    parser.add_argument("--out", type=Path, default=PREVIEWS)
    args = parser.parse_args()
    paths = [args.layers / f"{s}.json.gz" for s in args.slugs] or sorted(args.layers.glob("*.json.gz"))
    for path in paths:
        layer = json.loads(gzip.decompress(path.read_bytes()))
        target = args.out / f"{layer['slug']}.png"
        render(layer, target)
        print(target, flush=True)


if __name__ == "__main__":
    main()
