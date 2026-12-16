from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build_models


def sha(entry: dict[str, object], key: str) -> str:
    tier = entry.get(key)
    value = tier.get("sha256") if isinstance(tier, dict) else None
    if not isinstance(value, str):
        raise ValueError(f"{entry.get('name')} has no {key} hash")
    return value


def tier_hashes(entry: dict[str, object]) -> dict[str, str]:
    return {"room": sha({"room": entry}, "room"), "far": sha(entry, "far"), "hero": sha(entry, "hero")}


def main(argv: list[str]) -> None:
    out = Path(argv[0])
    wanted = set(argv[1].split(",")) if len(argv) > 1 and argv[1] else None
    build_models.MODEL_DIR = out / "models"
    build_models.BLEND_DIR = out / "blend"
    build_models.MODEL_DIR.mkdir(parents=True, exist_ok=True)
    found = {}
    for spec in build_models.load_specs(build_models.family_names()):
        if wanted is not None and spec.name not in wanted:
            continue
        found[spec.name] = tier_hashes(build_models.produce(spec))
        print(f"REBUILT {spec.name}", flush=True)
    (out / "hashes.json").write_text(json.dumps(found, indent=1, sort_keys=True))


main(sys.argv[sys.argv.index("--") + 1:])
