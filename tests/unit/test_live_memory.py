from __future__ import annotations

from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest
import torch

from src.world.live_learner import StreamSet, gather, scale_of, stream_set
from src.world.live_memory import (MemoryConfig, MemoryLearner, cell, create_memory_learner, load_memory_learner, read_loss, replayed, save_memory_learner, starting_states,
                                   unrolled, update_gate, watch_until)
from src.world.live_streams import EVENTS, Stream, running_scale
from tests.unit.test_live_learner import event_streams

SMALL = MemoryConfig(frame=0, memory=4, width=16, readout=8, unroll=6, batch=8, measures=(EVENTS[1],))


def small(found: list[Stream], watch: bool = True, through: bool = False) -> MemoryConfig:
    return replace(SMALL, frame=found[0].frames.shape[2], watch=watch, through=through)


def memory_run(config: MemoryConfig, found: list[Stream], seeds: list[int], end: int, device: str = "cpu",
               dtype: torch.dtype = torch.float64) -> tuple[MemoryLearner, StreamSet]:
    data = stream_set(found, dtype, torch.device(device), config.measures, config.unroll - 1)
    learner = create_memory_learner(config, data, seeds, [3e-3] * len(seeds))
    watch_until(learner, data, end, budget=1e9)
    return learner, data


@pytest.mark.parametrize(("watch", "through"), [(True, False), (False, False), (True, True)])
def test_one_batched_memory_learner_equals_each_start_learning_alone(watch: bool, through: bool) -> None:
    found = event_streams([1, 2, 3], 60, 1)
    seeds = [11, 12, 13]
    config = small(found, watch, through)
    together, _ = memory_run(config, found, seeds, 45)
    for s in range(3):
        alone, _ = memory_run(config, [found[s]], [seeds[s]], 45)
        assert np.allclose(np.nan_to_num(together.forecasts[s], nan=-9.0), np.nan_to_num(alone.forecasts[0], nan=-9.0), atol=1e-10)
        assert torch.allclose(together.states[s: s + 1], alone.states, atol=1e-10)
        for name, value in alone.params.items():
            assert torch.allclose(together.params[name][s: s + 1], value, atol=1e-10), name
    assert np.isfinite(together.forecasts[:, 5:45][~np.isnan(together.forecasts[:, 5:45])]).all()


def test_nothing_after_second_t_changes_a_memory_a_forecast_or_a_weight_up_to_t() -> None:
    base = event_streams([5], 60, 1)
    other = event_streams([5], 60, 1, changed_from=31)
    first, _ = memory_run(small(base), base, [3], 31)
    second, _ = memory_run(small(other), other, [3], 31)
    assert np.isfinite(first.forecasts[:, :31]).any()
    assert np.array_equal(np.nan_to_num(first.forecasts[:, :31], nan=-9.0), np.nan_to_num(second.forecasts[:, :31], nan=-9.0))
    assert torch.equal(first.states[:, :32], second.states[:, :32])
    for name in first.params:
        assert torch.equal(first.params[name], second.params[name])


def test_a_memory_run_cut_into_pieces_and_resumed_equals_one_uncut_run(tmp_path: Path) -> None:
    found = event_streams([1, 2], 60, 1)
    config = small(found)
    whole, data = memory_run(config, found, [1, 2], 45)
    part, _ = memory_run(config, found, [1, 2], 20)
    save_memory_learner(part, tmp_path)
    resumed = load_memory_learner(tmp_path, data)
    watch_until(resumed, data, 45, budget=1e9)
    assert np.array_equal(np.nan_to_num(whole.forecasts, nan=-9.0), np.nan_to_num(resumed.forecasts, nan=-9.0))
    assert torch.equal(whole.states, resumed.states)
    for name in whole.params:
        assert torch.equal(whole.params[name], resumed.params[name])


def test_the_untrained_memory_is_carried_second_by_second_with_weights_that_never_move() -> None:
    found = event_streams([4], 50, 1)
    config = small(found, watch=False)
    learner, data = memory_run(config, found, [7], 40)
    start, _ = memory_run(config, found, [7], 0)
    assert not any(k.startswith("memory") for k in learner.params) and "predictor.0.w" not in learner.params
    for name, value in learner.fixed.items():
        assert torch.equal(value, start.fixed[name])
    total, squares, memory = np.zeros(data.host.shape[3]), np.zeros(data.host.shape[3]), torch.zeros(1, 4, config.memory, dtype=torch.float64)
    for second in range(40):
        now = data.host[0, second].astype(np.float64)
        total, squares = total + now.sum(0), squares + (now ** 2).sum(0)
        mean, spread = running_scale(total, squares, 4 * (second + 1))
        scaled = torch.tensor((now - mean) / spread)[None]
        memory = cell(learner.fixed, memory, scaled)
        assert torch.allclose(learner.states[:, second + 1], memory, atol=1e-10)


def readout_grads(learner: MemoryLearner, data: StreamSet) -> dict[str, torch.Tensor | None]:
    picked = np.tile(np.array([[30, 0], [31, 1], [32, 2]]), (1, 1, 1))
    mean, spread = scale_of(learner.total, learner.squares, learner.seen, data.frames.device, data.frames.dtype)
    window, _, truths = gather(data, picked, mean, spread, learner.config.unroll)
    for value in learner.params.values():
        value.grad = None
    read_loss(learner, window, unrolled(learner, window, starting_states(learner, picked)), truths).sum().backward()
    return {k: v.grad for k, v in learner.params.items()}


def test_the_readout_reaches_the_memory_only_when_its_gradient_is_let_through() -> None:
    found = event_streams([2], 60, 1)
    stopped, data = memory_run(small(found), found, [5], 40)
    grads = readout_grads(stopped, data)
    assert all(g is None or float(g.abs().sum()) == 0.0 for k, g in grads.items() if k.startswith(("memory", "predictor")))
    assert any(g is not None and float(g.abs().sum()) > 0.0 for k, g in grads.items() if k.startswith("readout"))
    through, data = memory_run(small(found, through=True), found, [5], 40)
    grads = readout_grads(through, data)
    assert all(g is not None and float(g.abs().sum()) > 0.0 for k, g in grads.items() if k.startswith("memory"))


def test_a_memory_learner_refuses_a_short_past_or_a_progress_measure() -> None:
    found = event_streams([1], 40, 1)
    data = stream_set(found, torch.float64, torch.device("cpu"), (EVENTS[1],), 3)
    with pytest.raises(ValueError):
        create_memory_learner(small(found), data, [1], [3e-3])
    progress = stream_set([replace(found[0], truths=found[0].truths)], torch.float64, torch.device("cpu"), ("progress_3",), 5)
    with pytest.raises(ValueError):
        create_memory_learner(replace(small(found), measures=("progress_3",)), progress, [1], [3e-3])


@pytest.mark.skipif(not torch.backends.mps.is_available(), reason="needs the Apple GPU")
def test_a_float32_memory_learner_on_the_apple_gpu_watches_and_forecasts() -> None:
    found = event_streams([1, 2], 60, 1)
    learner, _ = memory_run(small(found), found, [1, 2], 50, "mps", torch.float32)
    assert np.isfinite(learner.forecasts[:, 5:50][~np.isnan(learner.forecasts[:, 5:50])]).all() and learner.next_second == 50


LABELS = replace(SMALL, watch=False, through=True, warmup=5)


def labels_run(found: list[Stream], seeds: list[int], end: int, rates: list[float], memory_rates: list[float],
               config: MemoryConfig | None = None) -> tuple[MemoryLearner, StreamSet]:
    chosen = config or replace(LABELS, frame=found[0].frames.shape[2])
    data = stream_set(found, torch.float64, torch.device("cpu"), chosen.measures, chosen.unroll + chosen.warmup - 1)
    learner = create_memory_learner(chosen, data, seeds, rates, memory_rates)
    watch_until(learner, data, end, budget=1e9)
    return learner, data


def test_the_memory_has_its_own_rate_and_a_zero_memory_rate_leaves_it_where_it_started() -> None:
    found = event_streams([1], 60, 1)
    start, _ = labels_run(found, [4], 0, [3e-3], [0.0])
    moved, _ = labels_run(found, [4], 50, [3e-3], [0.0])
    assert all(torch.equal(moved.params[k], start.params[k]) for k in moved.params if k.startswith("memory"))
    assert any(not torch.equal(moved.params[k], start.params[k]) for k in moved.params if k.startswith("readout"))
    other, _ = labels_run(found, [4], 50, [3e-3], [1e-2])
    assert any(not torch.equal(other.params[k], start.params[k]) for k in other.params if k.startswith("memory"))


def test_labels_learners_with_their_own_memory_rate_and_rebuilt_replay_batched_equal_each_start_alone() -> None:
    found = event_streams([1, 2, 3], 60, 1)
    seeds, rates, memory_rates = [11, 12, 13], [3e-3, 1e-3, 3e-3], [1e-2, 3e-3, 1e-3]
    together, _ = labels_run(found, seeds, 45, rates, memory_rates)
    for s in range(3):
        alone, _ = labels_run([found[s]], [seeds[s]], 45, [rates[s]], [memory_rates[s]])
        assert np.allclose(np.nan_to_num(together.forecasts[s], nan=-9.0), np.nan_to_num(alone.forecasts[0], nan=-9.0), atol=1e-10)
        assert np.allclose(np.nan_to_num(together.fresh[s], nan=-9.0), np.nan_to_num(alone.fresh[0], nan=-9.0), atol=1e-10)
        for name, value in alone.params.items():
            assert torch.allclose(together.params[name][s: s + 1], value, atol=1e-10), name


def test_the_rebuilt_replay_starts_from_zero_with_the_current_weights_and_the_fresh_forecast_reads_it() -> None:
    found = event_streams([2], 60, 1)
    learner, data = labels_run(found, [5], 45, [0.0], [0.0])
    picked = np.array([[[30, 0], [40, 3]]])
    mean, spread = scale_of(learner.total, learner.squares, learner.seen, data.frames.device, data.frames.dtype)
    window, _, _ = gather(data, picked, mean, spread, LABELS.unroll + LABELS.warmup)
    memory = torch.zeros(1, 2, LABELS.memory, dtype=torch.float64)
    weights = {**learner.fixed, **learner.params}
    for k in range(LABELS.unroll + LABELS.warmup):
        memory = cell(weights, memory, window[:, :, k])
    assert torch.allclose(replayed(learner, window, picked), memory, atol=1e-12)
    assert np.isfinite(learner.fresh[:, 10:45][data.valid[:, 10:45]]).all() and np.isnan(learner.fresh[:, :10]).all()
    assert not np.allclose(learner.fresh[:, 10:45][data.valid[:, 10:45]], learner.forecasts[:, 10:45][data.valid[:, 10:45]])


def test_with_a_rebuilt_replay_nothing_after_second_t_changes_anything_up_to_t_and_resuming_equals_one_run(tmp_path: Path) -> None:
    base = event_streams([5], 60, 1)
    other = event_streams([5], 60, 1, changed_from=31)
    first, _ = labels_run(base, [3], 31, [3e-3], [1e-3])
    second, _ = labels_run(other, [3], 31, [3e-3], [1e-3])
    assert np.array_equal(np.nan_to_num(first.fresh[:, :31], nan=-9.0), np.nan_to_num(second.fresh[:, :31], nan=-9.0))
    assert np.array_equal(np.nan_to_num(first.forecasts[:, :31], nan=-9.0), np.nan_to_num(second.forecasts[:, :31], nan=-9.0))
    for name in first.params:
        assert torch.equal(first.params[name], second.params[name])
    whole, data = labels_run(base, [3], 45, [3e-3], [1e-3])
    part, _ = labels_run(base, [3], 25, [3e-3], [1e-3])
    save_memory_learner(part, tmp_path)
    resumed = load_memory_learner(tmp_path, data)
    watch_until(resumed, data, 45, budget=1e9)
    assert np.array_equal(np.nan_to_num(whole.fresh, nan=-9.0), np.nan_to_num(resumed.fresh, nan=-9.0))
    for name in whole.params:
        assert torch.equal(whole.params[name], resumed.params[name])


def test_a_rebuilt_replay_needs_its_warm_up_and_unroll_behind_the_first_moment() -> None:
    found = event_streams([1], 40, 1)
    config = replace(LABELS, frame=found[0].frames.shape[2])
    data = stream_set(found, torch.float64, torch.device("cpu"), config.measures, config.unroll + config.warmup - 2)
    with pytest.raises(ValueError):
        create_memory_learner(config, data, [1], [3e-3], [3e-3])


def test_the_chrono_start_gives_each_memory_number_its_own_time_scale_from_2_to_32_seconds() -> None:
    found = event_streams([1, 2], 50, 1)
    plain, _ = labels_run(found, [3, 4], 0, [3e-3] * 2, [3e-3] * 2)
    chrono, _ = labels_run(found, [3, 4], 0, [3e-3] * 2, [3e-3] * 2, replace(LABELS, frame=found[0].frames.shape[2], memory=16, chrono=32))
    bias = chrono.params["memory.0.b"][:, 0].detach()
    kept = 1 - torch.sigmoid(bias[:, :16])
    assert float(kept.min()) >= 0.5 - 1e-12 and float(kept.max()) <= 31 / 32 + 1e-12
    assert float(kept.min()) < 0.75 and float(kept.max()) > 0.95 and not torch.equal(kept[0], kept[1])
    wider, _ = labels_run(found, [3, 4], 0, [3e-3] * 2, [3e-3] * 2, replace(LABELS, frame=found[0].frames.shape[2], memory=16))
    assert torch.equal(bias[:, 16:], wider.params["memory.0.b"][:, 0, 16:])
    assert torch.equal(chrono.params["memory.0.w"], wider.params["memory.0.w"]) and torch.equal(chrono.params["memory.1.w"], wider.params["memory.1.w"])
    assert plain.params["memory.0.b"].shape[-1] == 2 * LABELS.memory


def test_a_rebuilt_replay_run_saves_its_current_memory_and_a_half_precision_history_and_resumes_exactly(tmp_path: Path) -> None:
    found = event_streams([1, 2], 60, 1)
    config = replace(LABELS, frame=found[0].frames.shape[2], history_from=30)
    whole, data = labels_run(found, [1, 2], 55, [3e-3] * 2, [1e-3] * 2, config)
    part, _ = labels_run(found, [1, 2], 45, [3e-3] * 2, [1e-3] * 2, config)
    save_memory_learner(part, tmp_path)
    saved = torch.load(tmp_path / "state.pt", weights_only=False)
    assert "states" not in saved and saved["states_now"].dtype == torch.float64 and saved["states_now"].shape == (2, 4, LABELS.memory)
    assert saved["history"].dtype == torch.float16 and saved["history"].shape == (2, 15, 4, LABELS.memory)
    resumed = load_memory_learner(tmp_path, data)
    assert torch.allclose(resumed.states[:, 31:46], part.states[:, 31:46], atol=1e-2)
    watch_until(resumed, data, 55, budget=1e9)
    assert np.array_equal(np.nan_to_num(whole.forecasts, nan=-9.0), np.nan_to_num(resumed.forecasts, nan=-9.0))
    assert np.array_equal(np.nan_to_num(whole.fresh, nan=-9.0), np.nan_to_num(resumed.fresh, nan=-9.0))
    for name in whole.params:
        assert torch.equal(whole.params[name], resumed.params[name])


def test_the_update_gate_is_the_share_of_new_memory_that_the_cell_takes_in() -> None:
    found = event_streams([1], 40, 1)
    learner, _ = labels_run(found, [2], 0, [3e-3], [3e-3], replace(LABELS, frame=found[0].frames.shape[2], memory=16, chrono=32))
    weights = {**learner.fixed, **learner.params}
    generator = torch.Generator().manual_seed(1)
    memory = torch.rand(1, 5, 16, generator=generator, dtype=torch.float64)
    now = torch.randn(1, 5, found[0].frames.shape[2], generator=generator, dtype=torch.float64)
    update = update_gate(weights, memory, now)
    fresh = cell(weights, memory, now)
    candidate = (fresh - (1 - update) * memory) / update
    assert float(candidate.abs().max()) <= 1.0 + 1e-9
    quiet = update_gate(weights, torch.zeros(1, 1, 16, dtype=torch.float64), torch.zeros(1, 1, found[0].frames.shape[2], dtype=torch.float64))
    assert torch.allclose(quiet[0, 0], torch.sigmoid(weights["memory.0.b"][0, 0, :16]).detach(), atol=1e-12)
