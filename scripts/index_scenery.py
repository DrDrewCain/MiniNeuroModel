"""Build local map layers from downloaded OpenStreetMap XML extracts."""

from __future__ import annotations

import json
import math
from pathlib import Path
import sys
from xml.etree import ElementTree as ET

ASSETS = Path(__file__).resolve().parents[1] / "assets"
CREDIT = {
    "copyright": "© OpenStreetMap contributors",
    "license": "ODbL 1.0",
    "licenseUrl": "https://www.openstreetmap.org/copyright",
}


def coordinates(root: ET.Element, lon: float, lat: float) -> dict[str, tuple[float, float]]:
    east = 111200 * math.cos(math.radians(lat))
    return {n.attrib["id"]: ((float(n.attrib["lon"]) - lon) * east,
                              (lat - float(n.attrib["lat"])) * 111200)
            for n in root.findall("node")}


def tags(way: ET.Element) -> dict[str, str]:
    return {t.attrib["k"]: t.attrib["v"] for t in way.findall("tag")}


def synevyr(root: ET.Element) -> dict:
    xy = coordinates(root, 23.683, 48.617)
    ways = {w.attrib["id"]: [n.attrib["ref"] for n in w.findall("nd")] for w in root.findall("way")}
    lake = root.find("relation[@id='5951607']")
    if lake is None:
        raise ValueError("Missing Lake Synevyr relation")
    chains = [ways[m.attrib["ref"]][:] for m in lake.findall("member[@role='outer']")]
    outer = chains.pop()
    while chains:
        chain = next(c for c in chains if outer[-1] in (c[0], c[-1]))
        chains.remove(chain)
        outer.extend((chain if outer[-1] == chain[0] else chain[::-1])[1:])
    island = lake.find("member[@role='inner']")
    if island is None:
        raise ValueError("Missing island")
    inner = ways[island.attrib["ref"]]
    if outer[0] != outer[-1] or inner[0] != inner[-1]:
        raise ValueError("Shore or island is incomplete")
    cx, cz = [(min(t) + max(t)) / 2 for t in zip(*(xy[n] for n in outer))]
    scale = 9 / max(max(abs(xy[n][0] - cx), abs(xy[n][1] - cz)) for n in outer)

    def local(nodes: list[str]) -> list[list[float]]:
        return [[round((xy[n][0] - cx) * scale, 4), round((xy[n][1] - cz) * scale, 4)] for n in nodes]

    paths = []
    for way in root.findall("way"):
        if tags(way).get("highway") not in ("footway", "path"):
            continue
        segment: list[list[float]] = []
        for point in local(ways[way.attrib["id"]]):
            if abs(point[0]) < 17.8 and abs(point[1]) < 13.8:
                segment.append(point)
            else:
                if len(segment) > 1:
                    paths.append(segment)
                segment = []
        if len(segment) > 1:
            paths.append(segment)
    return dict(CREDIT, source="https://www.openstreetmap.org/relation/5951607",
                version=lake.attrib["version"], localScale=scale, shore=local(outer[:-1]),
                island=local(inner[:-1]), paths=paths)


if __name__ == "__main__":
    output = ASSETS / "blender/synevyr.json"
    data = synevyr(ET.parse(sys.argv[1]).getroot())
    output.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n")
