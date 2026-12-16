"""Build a static, browser-only drone simulator. Its weights are readable by visitors."""
from __future__ import annotations

import argparse
import gzip
import json
import re
import shutil
from typing import cast
from hashlib import sha256
from pathlib import Path

from scripts.world_lab import (CITIES, MODELS, MOTION, PAGE, ROOT, SCRIPTS, THREE, WEB_MODEL,
                               WEB_SHARD, Cities, catalogue, site)

ASSET = re.compile(r"""["'](?:\.?/)([a-z][a-z0-9_]*\.js)["']""")


def export(output: Path) -> None:
    # Refuse to mix local files or previous builds into an export.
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

    for file in ("fleet.svg", "fonts/public-sans.ttf", "places.json", "blender/synevyr.json"):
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
    for row in cast(list[dict], sites["kinds"]):
        kind = row["kind"]
        directory = output / "sites" / kind
        directory.mkdir(parents=True)
        for size in row["sizes"]:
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
    for name, digest in json.loads(manifest)["files"].items():
        if not WEB_SHARD.fullmatch(name) and name not in ("bpe.json", "dot.wasm"):
            raise ValueError(name)
        data = (WEB_MODEL / name).read_bytes()
        if sha256(data).hexdigest() != digest:
            raise ValueError(name)
        (directory / name).write_bytes(data)
    if sha256(MOTION.read_bytes()).hexdigest() not in (SCRIPTS / "motion.js").read_text():
        raise ValueError("Motion package mismatch")
    shutil.copyfile(MOTION, directory / "motion.bin")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    export(parser.parse_args().output)
