from __future__ import annotations

from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest
import torch

from src.world.jepa import effective_rank
from src.world.live_learner import (Config, Learner, StreamSet, adam_update, create_learner, health_of, load_learner, readout_loss_only, save_learner, stream_set, watch_until)
from src.world.live_streams import Stream, episode_stream
from tests.unit.test_live_streams import FIELDS, episode

SMALL = Config(kind="latent", context=2, frame=0, width=16, latent=6, readout=8, directions=8, batch=8)


def streams(seeds: list[int], seconds: int) -> list[Stream]:
    return [episode_stream(episode(seed, seconds), FIELDS, ("crossing_change",), seconds) for seed in seeds]


def small(kind: str, found: list[Stream]) -> Config:
    return replace(SMALL, kind=kind, frame=found[0].frames.shape[2])


def run(config: Config, found: list[Stream], seeds: list[int], end: int, rate: float = 3e-3, decode: float = 0.5) -> tuple[Learner, StreamSet]:
    data = stream_set(found, torch.float64, torch.device("cpu"))
    learner = create_learner(config, data, seeds, [rate] * len(seeds), [decode] * len(seeds))
    watch_until(learner, data, end, budget=1e9)
    return learner, data


def test_the_per_start_adam_matches_torch_adamw_for_one_start() -> None:
    torch.manual_seed(0)
    start = torch.randn(1, 3, 4, dtype=torch.float64)
    mine, theirs = start.clone(), start.clone().requires_grad_(True)
    first, second = torch.zeros_like(start), torch.zeros_like(start)
    optimizer = torch.optim.AdamW([theirs], lr=1e-2, weight_decay=1e-4)
    for step in range(1, 6):
        grad = torch.randn_like(start)
        mine = adam_update(mine, grad, first, second, torch.tensor([1e-2], dtype=torch.float64), np.array([step]), np.array([True]))
        theirs.grad = grad.clone()
        optimizer.step()
    assert torch.allclose(mine, theirs.detach(), atol=1e-12)


@pytest.mark.parametrize("kind", ["latent", "raw", "frozen"])
def test_one_batched_learner_equals_each_start_learning_alone(kind: str) -> None:
    found = streams([1, 2, 3], 60)
    seeds = [11, 12, 13]
    config = small(kind, found)
    together, _ = run(config, found, seeds, 40)
    for s in range(3):
        alone, _ = run(config, [found[s]], [seeds[s]], 40)
        assert np.allclose(np.nan_to_num(together.forecasts[s], nan=-9.0), np.nan_to_num(alone.forecasts[0], nan=-9.0), atol=1e-10)
        for name, value in alone.params.items():
            assert torch.allclose(together.params[name][s: s + 1], value, atol=1e-10), name
    assert np.isfinite(together.forecasts[:, 3:31][together.forecasts[:, 3:31] == together.forecasts[:, 3:31]]).all()


def test_nothing_after_second_t_changes_a_forecast_or_a_weight_up_to_t() -> None:
    rows = episode(5, 60)
    changed = [table.copy() for table in rows]
    for table in changed:
        table[31:, 3:] = np.random.default_rng(9).normal(size=table[31:, 3:].shape) * 5
    base = episode_stream(rows, FIELDS, ("crossing_change",), 60)
    other = episode_stream(changed, FIELDS, ("crossing_change",), 60)
    assert not np.array_equal(base.frames[31:], other.frames[31:])
    config = small("latent", [base])
    first, _ = run(config, [base], [3], 31)
    second, _ = run(config, [other], [3], 31)
    assert np.array_equal(np.nan_to_num(first.forecasts[:, :31], nan=-9.0), np.nan_to_num(second.forecasts[:, :31], nan=-9.0))
    for name in first.params:
        assert torch.equal(first.params[name], second.params[name])


def test_a_run_cut_into_pieces_and_resumed_equals_one_uncut_run(tmp_path: Path) -> None:
    found = streams([1, 2], 60)
    config = small("latent", found)
    whole, _ = run(config, found, [1, 2], 45)
    data = stream_set(found, torch.float64, torch.device("cpu"))
    part = create_learner(config, data, [1, 2], [3e-3, 3e-3], [0.5, 0.5])
    watch_until(part, data, 20, budget=1e9)
    save_learner(part, tmp_path / "piece")
    resumed = load_learner(tmp_path / "piece", data)
    watch_until(resumed, data, 45, budget=1e9)
    assert resumed.next_second == 45
    assert np.array_equal(np.nan_to_num(whole.forecasts, nan=-9.0), np.nan_to_num(resumed.forecasts, nan=-9.0))
    for name in whole.params:
        assert torch.equal(whole.params[name], resumed.params[name])
    assert [h["minute"] for h in whole.health] == [h["minute"] for h in resumed.health]


def test_the_readout_moves_no_encoder_weight_and_the_frozen_encoder_never_moves() -> None:
    found = streams([1], 60)
    learner, data = run(small("latent", found), found, [1], 20)
    for value in learner.params.values():
        value.grad = None
    loss = readout_loss_only(learner, data, 25)
    loss.backward()
    moved = {name: 0.0 if value.grad is None else float(value.grad.abs().sum()) for name, value in learner.params.items()}
    assert all(moved[name] == 0.0 for name in moved if name.startswith("encoder"))
    assert any(moved[name] > 0.0 for name in moved if name.startswith("readout"))
    frozen = create_learner(small("frozen", found), data, [1], [3e-3], [0.0])
    before = {name: value.clone() for name, value in frozen.fixed.items()}
    watch_until(frozen, data, 40, budget=1e9)
    assert all(torch.equal(before[name], frozen.fixed[name]) for name in before)
    assert not any(name.startswith("encoder") for name in frozen.params)


def test_the_health_rank_matches_the_effective_rank_of_the_same_latents() -> None:
    z = torch.randn(2, 300, 6, dtype=torch.float64) * torch.tensor([3.0, 2.0, 1.0, 0.5, 0.1, 0.01], dtype=torch.float64)
    ranks, spreads = health_of(z)
    for s in range(2):
        assert ranks[s] == pytest.approx(effective_rank(z[s]), rel=1e-6)
        assert spreads[s] == pytest.approx(float(z[s].std(0).mean()), rel=1e-6)


def known_stream(seed: int, seconds: int) -> Stream:
    rng = np.random.default_rng(seed)
    frames = rng.normal(size=(seconds, 4, 5)).astype(np.float32)
    chance = 1 / (1 + np.exp(-3 * frames[:, :, 0].astype(np.float64)))
    blocked = (rng.random((seconds, 4)) < chance).astype(np.float64)
    truths = np.zeros((seconds, 4, 6))
    truths[:, :, 0] = truths[:, :, 1] = blocked
    truths[:, :, 2] = 3 + frames[:, :, 1]
    truths[:, :, 3] = 5 + frames[:, :, 1]
    valid = np.zeros((seconds, 4), dtype=bool)
    valid[3: seconds - 8] = True
    return Stream(frames=frames, truths=truths, baselines=np.zeros_like(truths), stage=np.ones((seconds, 4), dtype=int), pace=np.ones((seconds, 4)), valid=valid)


def test_on_a_stream_where_blocked_follows_from_the_frame_the_cold_learner_beats_the_plain_rate() -> None:
    found = [known_stream(1, 700)]
    config = replace(SMALL, frame=5, context=1, width=32, latent=8, batch=32)
    learner, _ = run(config, found, [1], 700, rate=3e-3)
    late = slice(400, 690)
    truth = found[0].truths[late, :, 0]
    forecast = learner.forecasts[0, late, :, 0]
    plain = found[0].truths[3:392, :, 0].mean()
    assert np.mean((forecast - truth) ** 2) < 0.8 * np.mean((plain - truth) ** 2)


@pytest.mark.skipif(not torch.backends.mps.is_available(), reason="needs the Apple GPU")
def test_a_float32_learner_on_the_apple_gpu_watches_through_a_health_minute() -> None:
    found = streams([1], 70)
    data = stream_set(found, torch.float32, torch.device("mps"))
    learner = create_learner(small("latent", found), data, [1], [3e-3], [0.5])
    watch_until(learner, data, 61, budget=1e9)
    assert learner.health and learner.health[0]["minute"] == 1


def test_with_the_labels_gradient_let_through_the_readout_moves_the_encoder_and_no_predictor_is_made() -> None:
    found = streams([1], 60)
    config = replace(small("latent", found), through=True, watch=False)
    learner, data = run(config, found, [1], 20)
    assert not any(name.startswith(("predictor", "decoder")) for name in learner.params)
    for value in learner.params.values():
        value.grad = None
    readout_loss_only(learner, data, 25).backward()
    moved = {name: 0.0 if value.grad is None else float(value.grad.abs().sum()) for name, value in learner.params.items()}
    assert any(moved[name] > 0.0 for name in moved if name.startswith("encoder"))


@pytest.mark.parametrize(("through", "watch", "sample"), [(True, False, 0), (True, True, 0), (False, True, 24)])
def test_the_new_learners_batched_equal_each_start_learning_alone(through: bool, watch: bool, sample: int) -> None:
    found = streams([1, 2], 50)
    config = replace(small("latent", found), through=through, watch=watch, sigreg_batch=sample)
    together, _ = run(config, found, [21, 22], 35)
    for s in range(2):
        alone, _ = run(config, [found[s]], [21 + s], 35)
        assert np.allclose(np.nan_to_num(together.forecasts[s], nan=-9.0), np.nan_to_num(alone.forecasts[0], nan=-9.0), atol=1e-10)
        for name, value in alone.params.items():
            assert torch.allclose(together.params[name][s: s + 1], value, atol=1e-10), name


def test_a_larger_sigreg_sample_changes_the_learning_and_the_labels_gradient_changes_the_encoder() -> None:
    found = streams([1], 50)
    base, _ = run(small("latent", found), found, [3], 35)
    wider, _ = run(replace(small("latent", found), sigreg_batch=24), found, [3], 35)
    through, _ = run(replace(small("latent", found), through=True), found, [3], 35)
    assert not torch.equal(base.params["encoder.0.w"], wider.params["encoder.0.w"])
    assert not torch.equal(base.params["encoder.0.w"], through.params["encoder.0.w"])
