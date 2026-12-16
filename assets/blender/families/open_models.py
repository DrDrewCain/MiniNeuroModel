from __future__ import annotations

from typing import List

from import_open import load, mesh_sources, read_sources, specs
from minimac_kit import Spec

BUDGET = {"obstacle": 8000, "structure": 8000, "module": 6000, "robot": 20000, "dock": 12000, "dressing": 4000}
HERO_CAP = 150000


def collect() -> List[Spec]:
    found: List[Spec] = []
    for source in mesh_sources(read_sources()):
        imported = load(source)
        if imported is None:
            print(f"open model {source.name}: data/assets/{source.folder} not present, skipped", flush=True)
            continue
        found.extend(specs(imported, BUDGET, HERO_CAP))
    return found


SPECS = tuple(collect())
