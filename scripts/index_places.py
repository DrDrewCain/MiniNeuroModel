"""Make a local name index from the public GeoNames dump. No network at runtime."""

from __future__ import annotations

import json
from pathlib import Path
import sys
from zipfile import ZipFile


def build(cities: Path, countries: Path, subdivisions: Path, loop: Path | None = None) -> bytes:
    nation = {
        a[0]: [a[4], a[5], a[8]]
        for line in countries.read_text().splitlines()
        if line and not line.startswith("#") and len(a := line.split("\t")) > 8
    }
    region = {a[0]: a[1] for line in subdivisions.read_text().splitlines() if len(a := line.split("\t")) > 1}
    with ZipFile(cities) as source:
        lines = source.read("cities15000.txt").decode().splitlines()
    records: list[tuple[str, str, str, int, int, int]] = []
    for line in lines:
        a = line.split("\t")
        if len(a) < 19 or a[8] not in nation:
            continue
        key = a[8] + "." + a[10]
        # Store a climate band and population for generated scenery. No precise
        # coordinates or remote name lookup are needed to resolve a city.
        records.append(
            (a[1], a[2] if a[1] != a[2] else "", key, int(a[14]), round(float(a[4]) / 5) * 5, int(a[0]))
        )
    records.sort(key=lambda item: -item[3])
    data = dict(
        source="GeoNames cities15000, countryInfo and admin1CodesASCII",
        url="https://www.geonames.org/export/",
        license="CC BY 4.0",
        countries=nation,
        regions=region,
        cities=records,
    )
    if loop:
        from xml.etree import ElementTree as ET
        from scripts.index_scenery import chicago
        data["maps"] = {"4887398": chicago(ET.parse(loop).getroot())}
    return json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()


if __name__ == "__main__":
    dest = Path(__file__).resolve().parents[1] / "assets" / "places.json"
    dest.write_bytes(build(*(Path(p) for p in sys.argv[1:5])))
