from __future__ import annotations

import argparse
import gzip
import json
import re
import shutil
from hashlib import sha256
from pathlib import Path

from scripts.world_lab import (CITIES, MODELS, PAGE, ROOT, SCRIPTS, THREE, WEB_MODEL, Cities, brain_table,
                               catalogue, site)

ASSET = re.compile(r"""["'](?:\.?/)([a-z][a-z0-9_]*\.js)["']""")


def export(output: Path) -> None:
    output.mkdir(parents=True, exist_ok=False)
    page = PAGE.read_text().replace('<html lang="en">', '<html lang="en" data-static-fleet>', 1)
    if "data-static-fleet>" not in page:
        raise ValueError("No static entry point")
    (output / "index.html").write_text(page)
    pending = set(ASSET.findall(page))
    while pending:
        name = pending.pop()
        target = output / name
        if target.exists() or name == "world_checks.js":
            continue
        source = THREE if name == "three.js" else SCRIPTS / name
        if source.is_symlink():
            raise ValueError(name)
        shutil.copyfile(source, target)
        if source != THREE:
            pending.update(ASSET.findall(source.read_text()))

    for file in ("fonts/public-sans.ttf", "places.json", "blender/synevyr.json"):
        shutil.copyfile(ROOT / "assets" / file, output / Path(file).name)
    for source in MODELS.rglob("*"):
        if source.is_file() and source.suffix in (".png", ".json") and not source.is_symlink():
            target = output / "models" / source.relative_to(MODELS)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
    maps = Cities(CITIES)
    (output / "city").mkdir()
    index = maps.index()
    if not index:
        raise ValueError("Missing cities")
    (output / "cities.json").write_bytes(index)
    for entry in json.loads(index)["cities"]:
        for piece in [entry, *entry.get("pieces", [])]:
            slug = piece["slug"]
            raw = maps.layer(slug)
            if raw is None:
                raise ValueError(f"Missing or corrupt city {slug}")
            (output / "city" / (slug + ".json")).write_bytes(gzip.decompress(raw))

    sites = catalogue()
    (output / "sites.json").write_text(json.dumps(sites))
    kinds = sites["kinds"]
    if not isinstance(kinds, list):
        raise ValueError("Site catalogue has no kinds")
    for row in kinds:
        kind, sizes = (row.get("kind"), row.get("sizes")) if isinstance(row, dict) else (None, None)
        if not isinstance(kind, str) or not isinstance(sizes, list):
            raise ValueError("Malformed site catalogue row")
        directory = output / "sites" / kind
        directory.mkdir(parents=True)
        for size in sizes:
            for variant in range(3):
                raw = site(f"kind={kind}&seed={7200+variant}&size={size}")
                if not raw:
                    raise ValueError(f"Cannot generate {kind} {size}")
                (directory / f"{size}-{variant}.json").write_bytes(raw)

    directory = output / "brain"
    directory.mkdir()
    manifest = (WEB_MODEL / "manifest.json").read_bytes()
    if sha256(manifest).hexdigest() not in (SCRIPTS / "minimac_web.js").read_text():
        raise ValueError("Model manifest mismatch")
    (directory / "manifest.json").write_bytes(manifest)
    served = brain_table(WEB_MODEL)
    for name, digest in json.loads(manifest)["files"].items():
        if name not in served:
            raise ValueError(name)
        data = (WEB_MODEL / name).read_bytes()
        if sha256(data).hexdigest() != digest:
            raise ValueError(name)
        (directory / name).write_bytes(data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    export(parser.parse_args().output)
