import ast
import itertools
import json
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path

import pytest
import torch

import src.model
from src.model.llm import ContinualLLM, ModelConfig
from src.model.sparse import RoutedSwiGLU

PACKAGE = Path(src.model.__file__).resolve().parent
ROOT = PACKAGE.parents[1]
CORE = ("llm", "sparse", "reasoning")
CALLER_NAMES = {
    "llm": ("ContinualLLM", "ModelConfig", "count_parameters", "RoutedSwiGLU", "Plan", "plan_text"),
    "sparse": ("SPLITS", "RoutedSwiGLU", "Split", "allocation", "capacity", "expand", "layout", "ranking", "stalled"),
    "reasoning": ("Plan", "plan_motion", "plan_text", "search"),
}
RESOLVE_EVERY_ANNOTATION = """
import dataclasses, importlib, inspect, json, sys, typing
order, expected = sys.argv[1].split(","), json.loads(sys.argv[2])
for name in order:
    importlib.import_module("src.model." + name)
for name, names in expected.items():
    module = sys.modules["src.model." + name]
    missing = [n for n in names if not hasattr(module, n)]
    assert not missing, (name, missing)
for module in [m for n, m in sorted(sys.modules.items()) if n.split(".")[-1] in expected and n.startswith("src.model.")]:
    for value in vars(module).values():
        if getattr(value, "__module__", None) != module.__name__:
            continue
        targets = [value] if inspect.isfunction(value) or dataclasses.is_dataclass(value) else []
        if inspect.isclass(value):
            targets += [member for member in vars(value).values() if inspect.isfunction(member)]
        for target in targets:
            typing.get_type_hints(target)
assert sys.modules["src.model.llm"].RoutedSwiGLU is sys.modules["src.model.sparse"].RoutedSwiGLU
assert sys.modules["src.model.llm"].plan_text is sys.modules["src.model.reasoning"].plan_text
"""


def import_time_statements(node: ast.AST) -> Iterator[ast.Import | ast.ImportFrom]:
    for child in ast.iter_child_nodes(node):
        if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            continue
        if isinstance(child, (ast.Import, ast.ImportFrom)):
            yield child
        yield from import_time_statements(child)


def siblings(statement: ast.Import | ast.ImportFrom) -> set[str]:
    if isinstance(statement, ast.Import):
        targets = [alias.name for alias in statement.names]
    else:
        base = statement.module or ""
        if statement.level:
            base = "src.model" + (f".{base}" if base else "")
        targets = [f"{base}.{alias.name}" for alias in statement.names] if base == "src.model" else [base]
    return {target.split(".")[2] for target in targets if target.startswith("src.model.")}


def import_graph() -> dict[str, set[str]]:
    modules = {path.stem for path in PACKAGE.glob("*.py")}
    return {path.stem: {name for statement in import_time_statements(ast.parse(path.read_text()))
                        for name in siblings(statement)} & modules
            for path in PACKAGE.glob("*.py")}


def reachable(graph: dict[str, set[str]], start: str) -> set[str]:
    seen: set[str] = set()
    frontier = list(graph[start])
    while frontier:
        name = frontier.pop()
        if name not in seen:
            seen.add(name)
            frontier.extend(graph.get(name, ()))
    return seen


def test_the_core_model_modules_have_no_import_cycle_even_through_type_only_imports() -> None:
    graph = import_graph()
    assert [name for name in CORE if name in reachable(graph, name)] == []


@pytest.mark.parametrize("order", list(itertools.permutations(CORE)), ids=lambda order: "-".join(order))
def test_every_first_import_order_defines_every_name_its_annotations_use(order: tuple[str, ...]) -> None:
    finished = subprocess.run([sys.executable, "-c", RESOLVE_EVERY_ANNOTATION, ",".join(order), json.dumps(CALLER_NAMES)],
                              cwd=ROOT, capture_output=True, text=True, timeout=120)
    assert finished.returncode == 0, finished.stderr[-2000:]


def test_the_released_architectures_keep_their_parameters_and_checkpoint_keys() -> None:
    dense = ModelConfig(vocab_size=8000, d_model=896, num_layers=16, num_query_heads=14, num_kv_heads=2, d_ff=3584,
                        max_seq_len=1024)
    grown = ModelConfig(**{**vars(dense), "expert_counts": (7,) * 5 + (6,) * 11})
    with torch.device("meta"):
        base, routed = ContinualLLM(dense), ContinualLLM(grown)
    assert sum(p.numel() for p in base.parameters()) == 190_698_368
    assert sum(p.numel() for p in routed.parameters()) == 1_009_661_184
    assert (len(base.state_dict()), len(routed.state_dict())) == (147, 418)
    assert all(isinstance(layer.feed_forward, RoutedSwiGLU) for layer in routed.layers)
    assert {"layers.0.feed_forward.router.weight", "layers.0.feed_forward.experts.6.w3.weight",
            "layers.15.feed_forward.experts.5.w2.weight"} <= set(routed.state_dict())
