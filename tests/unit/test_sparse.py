from __future__ import annotations

import copy
import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest
import torch

from scripts.package_edge import RUNTIME
from src.model.llm import ContinualLLM, ModelConfig
from src.model.sparse import RoutedSwiGLU, Split, allocation, capacity, expand, stalled

ROOT = Path(__file__).resolve().parents[2]


def tiny(seed: int = 0, layers: int = 2) -> ContinualLLM:
    torch.manual_seed(seed)
    config = ModelConfig(vocab_size=64, d_model=16, num_layers=layers, num_query_heads=2, num_kv_heads=1, d_ff=32,
                         max_seq_len=32)
    model = ContinualLLM(config)
    model.eval()
    return model


def probe() -> torch.Tensor:
    return torch.randint(0, 64, (2, 16), generator=torch.Generator().manual_seed(5))


def routed(model: ContinualLLM, layer: int) -> RoutedSwiGLU:
    module = model.layers[layer].feed_forward
    assert isinstance(module, RoutedSwiGLU)
    return module


def test_allocation_has_no_parameter_ceiling() -> None:
    model = tiny()
    counts = allocation(model, 100_000)
    assert sum(counts) == 2 + 100_000
    assert max(counts) - min(counts) <= 1
    assert allocation(model, 1) == [2, 1]


@pytest.mark.parametrize(("additions", "offset"), [(0, 0), (-1, 0), (1, -1)])
def test_allocation_requires_positive_additions_and_a_nonnegative_offset(additions: int, offset: int) -> None:
    with pytest.raises(ValueError):
        allocation(tiny(), additions, offset)


def test_uncapped_expansion_preserves_the_function_and_reports_donors() -> None:
    model = tiny()
    inputs = probe()
    with torch.no_grad():
        before = model(inputs)[0]
    start = capacity(model)["total"]
    assert expand(model, 1) == [Split(0, 1, 0)]
    with torch.no_grad():
        model(inputs)
    busiest = max(range(2), key=lambda i: routed(model, 0).last_counts[i])
    splits = expand(model, 7)
    assert model.config.expert_counts == (5, 5)
    assert [(s.layer, s.expert) for s in splits] == [(0, 2), (0, 3), (0, 4), (1, 1), (1, 2), (1, 3), (1, 4)]
    assert splits[0] == Split(0, 2, busiest) and splits[3] == Split(1, 1, 0)
    with torch.no_grad():
        after = model(inputs)[0]
    torch.testing.assert_close(after, before, rtol=1e-4, atol=3e-4)
    per_expert = 3 * 16 * 32
    assert capacity(model)["total"] == start + 8 * per_expert + 2 * 5 * 16
    assert capacity(model)["active_per_token"] == start + 2 * 5 * 16
    for split in splits:
        module = routed(model, split.layer)
        for new, old in zip(module.experts[split.expert].parameters(), module.experts[split.donor].parameters()):
            assert torch.equal(new, old)


def test_consecutive_offsets_propose_different_splits_even_with_a_unique_smallest_layer() -> None:
    model = tiny(layers=3)
    expand(model, 1)
    with torch.no_grad():
        model(probe())
    assert model.config.expert_counts == (2, 1, 1)
    proposals = []
    for offset in range(6):
        trial = copy.deepcopy(model)
        proposals.append(expand(trial, 1, offset))
    assert [p[0].layer for p in proposals] == [1, 2, 0, 1, 2, 0]
    assert all(a != b for a, b in zip(proposals, proposals[1:]))
    busy = routed(model, 0).last_counts
    order = sorted(range(2), key=lambda i: -busy[i])
    assert proposals[2] == [Split(0, 2, order[0])] and proposals[5] == [Split(0, 2, order[1])]


def test_redirect_sends_an_experts_tokens_to_its_donor() -> None:
    model = tiny()
    expand(model, 1)
    module = routed(model, 0)
    inputs = probe()
    with torch.no_grad():
        model(inputs)
        assert module.last_counts[1] > 0
        module.redirect = {1: 0}
        model(inputs)
    assert module.last_counts == [inputs.numel(), 0]
    assert "redirect" not in "".join(model.state_dict())


def test_redirect_is_inert_in_training_mode() -> None:
    model = tiny()
    expand(model, 1)
    module = routed(model, 0)
    inputs = probe()
    model.train()
    plain = model(inputs)[0]
    counts = list(module.last_counts)
    module.redirect = {1: 0}
    redirected = model(inputs)[0]
    assert torch.equal(plain, redirected) and module.last_counts == counts and counts[1] > 0


@pytest.mark.parametrize("redirect", [{1: 2}, {2: 0}, {-1: 0}, {1: 1}])
def test_redirect_refuses_experts_outside_the_layer(redirect: dict[int, int]) -> None:
    model = tiny()
    expand(model, 1)
    routed(model, 0).redirect = redirect
    with pytest.raises(ValueError):
        with torch.no_grad():
            model(probe())


def test_redirect_refuses_unresolved_chains() -> None:
    model = tiny()
    expand(model, 1)
    expand(model, 1)
    expand(model, 1)
    routed(model, 0).redirect = {2: 1, 1: 0}
    with pytest.raises(ValueError, match="themselves"):
        with torch.no_grad():
            model(probe())


@pytest.mark.parametrize(("losses", "patience", "expected"), [
    ([3., 2.9, 2.8], 1, False),
    ([3., 3., 3.], 1, True),
    ([3., 3.], 2, False),
    ([3., 3., 2.9995], 2, True),
    ([3., 2.99, 3.], 1, True),
    ([3., 3., 3.5], 1, False),
    ([3., 2.5, 2.999], 2, False),
    ([3.1, 3., 2.95], 1, False),
])
def test_stalled_needs_a_full_window_without_min_gain_improvement(losses: list[float], patience: int,
                                                                   expected: bool) -> None:
    assert stalled(losses, patience, .001) is expected


def test_stalled_refuses_invalid_policies_and_losses() -> None:
    with pytest.raises(ValueError):
        stalled([3., 3.], 0)
    with pytest.raises(ValueError):
        stalled([3., float("nan")], 1)


def test_packaged_runtime_imports_from_exactly_the_listed_files(tmp_path: Path) -> None:
    modules = []
    for folder, names in RUNTIME.items():
        (tmp_path / folder).mkdir(parents=True, exist_ok=True)
        for name in names:
            shutil.copy2(ROOT / folder / f"{name}.py", tmp_path / folder / f"{name}.py")
            dotted = folder.replace("/", ".")
            modules.append(dotted if name == "__init__" else f"{dotted}.{name}")
    script = ("import importlib, sys\nsys.path[:0] = [sys.argv[1]]\n"
              "for name in sys.argv[2:]:\n    module = importlib.import_module(name)\n"
              "    assert module.__file__.startswith(sys.argv[1]), module.__file__\n")
    environment = {k: v for k, v in os.environ.items() if k not in ("PYTHONPATH", "PYTHONHOME")}
    environment["OMP_NUM_THREADS"] = "1"
    result = subprocess.run([sys.executable, "-I", "-c", script, str(tmp_path), *modules], cwd=tmp_path,
                            capture_output=True, text=True, env=environment, timeout=600)
    assert result.returncode == 0, result.stderr[-2000:]
