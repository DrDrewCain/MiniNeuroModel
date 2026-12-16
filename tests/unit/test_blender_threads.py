import ast
import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
BLENDER = ROOT / "assets" / "blender"
sys.path.insert(0, str(BLENDER))

from blender_threads import THREADS, capped, thread_cap

BUILD = ["Blender", "-b", "--factory-startup", "-t", "4", "--python", "assets/blender/build_models.py", "--",
         "--family", "delivery"]


def test_the_cap_is_four_threads() -> None:
    assert THREADS == 4


@pytest.mark.parametrize("argv,cap", [
    (BUILD, 4),
    (["Blender", "-b", "--threads", "2", "--python", "x.py"], 2),
    (["Blender", "-b", "--python", "x.py", "-t", "4"], None),
    (["Blender", "-b", "--python", "x.py", "--", "-t", "4"], None),
    (["Blender", "-b", "--factory-startup", "--python", "x.py"], None),
    (["Blender", "-b", "-t", "0", "--python", "x.py"], 0),
    (["Blender", "-b", "-t", "many", "--python", "x.py"], None),
])
def test_only_a_thread_flag_before_the_script_counts(argv: list, cap: object) -> None:
    assert thread_cap(argv) == cap


@pytest.mark.parametrize("value,ok", [("1", True), ("4", True), ("0", False), ("5", False), ("14", False)])
def test_builds_refuse_more_than_four_threads_or_all_cores(value: str, ok: bool) -> None:
    assert capped(["Blender", "-b", "-t", value, "--python", "x.py"]) is ok


def commands() -> list:
    found = []
    for path in (ROOT / "assets" / "MODELS.md", ROOT / "SITES.md", BLENDER / "build_models.py"):
        text = path.read_text().replace("\\\n", " ")
        found += [(path.name, line) for line in text.splitlines() if "build_models.py --" in line and "-b" in line]
    return found


def test_every_documented_build_command_caps_threads_before_the_script() -> None:
    found = commands()
    assert len(found) >= 3
    for name, line in found:
        assert re.search(r"(^|\s)-t 4\s.*--python\s", line), (name, line)


def test_the_identity_rebuild_caps_threads() -> None:
    tree = ast.parse((ROOT / "tests" / "unit" / "test_exporter_identity.py").read_text())
    lists = [node for node in ast.walk(tree) if isinstance(node, ast.List)
             and any(isinstance(e, ast.Constant) and e.value == "--python" for e in node.elts)]
    assert lists
    for node in lists:
        words = [e.value if isinstance(e, ast.Constant) else None for e in node.elts]
        assert words.index("-t") < words.index("--python") and words[words.index("-t") + 1] == "4"


def calls(path: Path, function: str) -> set:
    tree = ast.parse(path.read_text())
    body = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == function)
    return {n.func.id for n in ast.walk(body) if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)}


@pytest.mark.parametrize("function", ["main", "produce"])
def test_every_build_path_checks_the_cap(function: str) -> None:
    assert "require_thread_cap" in calls(BLENDER / "build_models.py", function)


def test_bakes_pin_cycles_to_the_cap_on_the_cpu() -> None:
    text = (BLENDER / "bake_maps.py").read_text()
    assert 'scene.render.threads_mode = "FIXED"' in text
    assert "scene.render.threads = THREADS" in text
    assert 'scene.cycles.device = "CPU"' in text
