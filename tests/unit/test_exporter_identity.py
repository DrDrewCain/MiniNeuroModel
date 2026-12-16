import json
import os
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
BLENDER = Path(os.environ.get("MINIMAC_BLENDER", "/Applications/Blender.app/Contents/MacOS/Blender"))
CHECK = ROOT / "assets" / "blender" / "rebuild_check.py"
MANIFEST = ROOT / "assets" / "models" / "manifest.json"
pytestmark = pytest.mark.skipif(os.environ.get("MINIMAC_BLENDER_IDENTITY") != "1" or not BLENDER.exists(),
                                reason="set MINIMAC_BLENDER_IDENTITY=1 to rebuild every model in headless Blender")


def recorded() -> dict:
    models = json.loads(MANIFEST.read_text())["models"]
    return {m["name"]: {"room": m["sha256"], "far": m["far"]["sha256"], "hero": m["hero"]["sha256"]} for m in models}


def test_rebuilding_every_model_reproduces_every_published_tier_byte_for_byte(tmp_path: Path) -> None:
    before = recorded()
    names = os.environ.get("MINIMAC_IDENTITY_ONLY", "")
    command = ["nice", "-n", "10", str(BLENDER), "-b", "--factory-startup", "-t", "4", "--python-exit-code", "1", "--python", str(CHECK), "--",
               str(tmp_path), names]
    subprocess.run(command, check=True, cwd=ROOT, timeout=6 * 3600, stdout=subprocess.DEVNULL)
    after = json.loads((tmp_path / "hashes.json").read_text())
    expected = {n: h for n, h in before.items() if not names or n in names.split(",")}
    changed = sorted(f"{name}.{tier}" for name, tiers in expected.items() for tier, digest in tiers.items()
                     if after.get(name, {}).get(tier) != digest)
    assert set(after) >= set(expected)
    assert changed == []
