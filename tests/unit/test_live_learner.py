from __future__ import annotations

from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest
import torch

from src.world.jepa import effective_rank
from src.world.live_learner import (Config, Learner, StreamSet, adam_update, create_learner, decode_loss, final_weights, health_of, latent_scaled, layers, load_learner,
                                    mlp, note_latents, picks, range_features, readout_loss_only, readout_of, readout_range, save_learner, stream_set, tent_features,
                                    watch_until)
from src.world.live_streams import EVENTS, Stream, episode_events, episode_stream
from src.world.motion import MOVING_STAGES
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


def event_streams(seeds: list[int], seconds: int, column: int, changed_from: int = 0) -> list[Stream]:
    found = []
    for seed in seeds:
        rows = episode(seed, seconds)
        if changed_from:
            for table in rows:
                table[changed_from:, 3:] = np.random.default_rng(9).normal(size=table[changed_from:, 3:].shape) * 5
        found.append(replace(episode_stream(rows, FIELDS, ("crossing_change",), seconds), truths=episode_events(rows, FIELDS, seconds)[..., [column]]))
    return found


def event_run(kind: str, context: int, column: int, found: list[Stream], seeds: list[int], end: int) -> tuple[Learner, StreamSet]:
    measures = (EVENTS[column],)
    data = stream_set(found, torch.float64, torch.device("cpu"), measures, context - 1)
    learner = create_learner(replace(small(kind, found), context=context, measures=measures), data, seeds, [3e-3] * len(seeds), [0.0] * len(seeds))
    watch_until(learner, data, end, budget=1e9)
    return learner, data


def test_a_learner_on_one_event_reads_only_that_event_s_asked_moving_moments_from_its_first_second() -> None:
    found = event_streams([1, 2], 60, 1)
    learner, data = event_run("raw", 8, 1, found, [1, 2], 50)
    truths = np.stack([s.truths for s in found])
    stage = np.stack([s.stage for s in found])
    assert not data.valid[:, :7].any() and data.valid[:, 7:52].all()
    assert np.array_equal(data.moving, data.valid & np.isin(stage, MOVING_STAGES) & np.isfinite(truths[..., 0]))
    assert learner.forecasts.shape == (2, 60, 4, 1)
    assert np.isnan(learner.forecasts[:, :7]).all() and np.isfinite(learner.forecasts[:, 7:50][data.valid[:, 7:50]]).all()
    for second in range(20, 50):
        chosen, active = picks(learner, data.moving_pools, data.moving, second, 1)
        for s in range(2):
            if active[s]:
                assert data.moving[s, chosen[s, :, 0], chosen[s, :, 1]].all()


def test_a_learner_refuses_streams_without_its_context_behind_the_first_moment_or_asking_other_measures() -> None:
    found = event_streams([1], 40, 0)
    data = stream_set(found, torch.float64, torch.device("cpu"), (EVENTS[0],), 6)
    with pytest.raises(ValueError):
        create_learner(replace(small("raw", found), context=8, measures=(EVENTS[0],)), data, [1], [3e-3], [0.0])
    with pytest.raises(ValueError):
        create_learner(replace(small("raw", found), context=4, measures=(EVENTS[1],)), data, [1], [3e-3], [0.0])
    with pytest.raises(ValueError):
        stream_set(found, torch.float64, torch.device("cpu"), EVENTS, 6)


@pytest.mark.parametrize(("kind", "context", "column"), [("raw", 8, 1), ("latent", 6, 0), ("raw", 1, 0)])
def test_learners_with_a_long_or_one_second_context_batched_equal_each_start_alone(kind: str, context: int, column: int) -> None:
    found = event_streams([1, 2, 3], 60, column)
    seeds = [11, 12, 13]
    together, _ = event_run(kind, context, column, found, seeds, 45)
    for s in range(3):
        alone, _ = event_run(kind, context, column, [found[s]], [seeds[s]], 45)
        assert np.allclose(np.nan_to_num(together.forecasts[s], nan=-9.0), np.nan_to_num(alone.forecasts[0], nan=-9.0), atol=1e-10)
        for name, value in alone.params.items():
            assert torch.allclose(together.params[name][s: s + 1], value, atol=1e-10), name


@pytest.mark.parametrize(("kind", "context"), [("raw", 8), ("latent", 6)])
def test_with_a_long_context_nothing_after_second_t_changes_a_forecast_or_a_weight_up_to_t(kind: str, context: int) -> None:
    base = event_streams([5], 60, 0)
    other = event_streams([5], 60, 0, changed_from=31)
    assert not np.array_equal(base[0].frames[31:], other[0].frames[31:])
    first, _ = event_run(kind, context, 0, base, [3], 31)
    second, _ = event_run(kind, context, 0, other, [3], 31)
    assert np.array_equal(np.nan_to_num(first.forecasts[:, :31], nan=-9.0), np.nan_to_num(second.forecasts[:, :31], nan=-9.0))
    assert np.isfinite(first.forecasts[:, context:31]).any()
    for name in first.params:
        assert torch.equal(first.params[name], second.params[name])


@pytest.mark.parametrize("now", [False, True])
def test_the_decoder_reproduces_the_numbers_ahead_and_with_decode_now_this_second_s_numbers_from_the_current_latent(now: bool) -> None:
    found = event_streams([1, 2], 50, 0)
    config = replace(small("latent", found), context=6, measures=(EVENTS[0],), decode_now=now)
    data = stream_set(found, torch.float64, torch.device("cpu"), config.measures, 5)
    learner = create_learner(config, data, [1, 2], [3e-3, 3e-3], [0.5, 0.25])
    generator = torch.Generator().manual_seed(0)
    window = torch.randn(2, 3, 6 + 8, config.frame, generator=generator, dtype=torch.float64)
    z = torch.randn(2, 3, config.latent, generator=generator, dtype=torch.float64)
    predicted = torch.randn(2, 15, config.latent, generator=generator, dtype=torch.float64)
    decoder = layers(learner.params, "decoder")
    ahead = torch.cat([window[:, :, 5 + k] for k in (1, 2, 3, 5, 8)], dim=1)
    squared = [((mlp(decoder, predicted) - ahead) ** 2).sum(dim=(1, 2))]
    if now:
        squared.append(((mlp(decoder, z) - window[:, :, 5]) ** 2).sum(dim=(1, 2)))
    expected = torch.tensor([0.5, 0.25], dtype=torch.float64) * sum(squared) / ((18 if now else 15) * config.frame)
    assert torch.allclose(decode_loss(learner, z, predicted, window), expected, atol=1e-12)


def test_final_weights_keep_only_the_chosen_starts_weights_without_the_optimiser_moments() -> None:
    found = event_streams([1, 2, 3], 50, 0)
    config = replace(small("frozen", found), context=6, measures=(EVENTS[0],))
    data = stream_set(found, torch.float64, torch.device("cpu"), config.measures, 5)
    learner = create_learner(config, data, [1, 2, 3], [3e-3] * 3, [0.0] * 3)
    watch_until(learner, data, 20, budget=1e9)
    kept = final_weights(learner, [0, 2])
    assert set(kept) == set(learner.params) | set(learner.fixed)
    for name, value in kept.items():
        source = learner.params.get(name, learner.fixed.get(name))
        assert source is not None and not value.requires_grad and value.device.type == "cpu"
        assert torch.equal(value, source.detach()[[0, 2]].cpu())


def test_the_frozen_encoder_readout_is_the_same_with_or_without_training_its_predictor() -> None:
    found = event_streams([1, 2], 60, 1)
    forecasts = []
    for watch in (True, False):
        config = replace(small("frozen", found), context=6, measures=(EVENTS[1],), watch=watch)
        data = stream_set(found, torch.float64, torch.device("cpu"), config.measures, 5)
        learner = create_learner(config, data, [1, 2], [3e-3, 1e-3], [0.0, 0.0])
        watch_until(learner, data, 55, budget=1e9)
        forecasts.append(np.nan_to_num(learner.forecasts, nan=-9.0))
    assert np.isfinite(forecasts[0]).all() and (forecasts[0] != -9.0).any()
    assert np.allclose(forecasts[0], forecasts[1], atol=1e-12)


def test_the_encoder_and_the_readout_each_learn_at_their_own_rate() -> None:
    found = event_streams([1, 2], 50, 0)
    config = replace(small("latent", found), context=6, measures=(EVENTS[0],), watch=False, through=True)
    data = stream_set(found, torch.float64, torch.device("cpu"), config.measures, 5)
    learner = create_learner(config, data, [1, 2], [0.0, 3e-3], [0.0, 0.0], readout_rates=[3e-3, 0.0])
    before = {k: v.detach().clone() for k, v in learner.params.items()}
    watch_until(learner, data, 40, budget=1e9)
    for name, value in learner.params.items():
        moved = [not torch.equal(value.detach()[s], before[name][s]) for s in (0, 1)]
        assert moved == ([True, False] if name.startswith("readout") else [False, True]), name


def test_noted_latents_give_their_running_mean_and_spread_to_the_scaling() -> None:
    found = event_streams([1], 40, 0)
    config = replace(small("frozen", found), context=6, measures=(EVENTS[0],), scale_latent=True)
    data = stream_set(found, torch.float64, torch.device("cpu"), config.measures, 5)
    learner = create_learner(config, data, [1], [3e-3], [0.0])
    generator = torch.Generator().manual_seed(4)
    first, second = torch.randn(1, 4, config.latent, generator=generator, dtype=torch.float64), torch.randn(1, 4, config.latent, generator=generator, dtype=torch.float64) * 3
    note_latents(learner, first)
    note_latents(learner, second)
    both = torch.cat([first, second], dim=1)[0].numpy()
    probe = torch.randn(1, 2, config.latent, generator=generator, dtype=torch.float64)
    expected = (probe[0].numpy() - both.mean(axis=0)) / both.std(axis=0)
    assert learner.latent_seen == 8
    assert np.allclose(latent_scaled(learner, probe)[0].numpy(), expected, atol=1e-10)


def test_a_scaled_latent_learner_notes_every_machine_at_every_forecast_second() -> None:
    found = event_streams([1, 2], 40, 0)
    config = replace(small("frozen", found), context=6, measures=(EVENTS[0],), scale_latent=True)
    data = stream_set(found, torch.float64, torch.device("cpu"), config.measures, 5)
    learner = create_learner(config, data, [1, 2], [3e-3, 3e-3], [0.0, 0.0])
    watch_until(learner, data, 30, budget=1e9)
    forecast_seconds = int(data.valid[:, :30].any(axis=(0, 2)).sum())
    assert learner.latent_seen == forecast_seconds * data.host.shape[2]
    assert learner.latent_total.shape == (2, config.latent) and np.isfinite(learner.latent_squares).all()


def test_tent_features_split_each_number_into_fixed_tents_that_sum_to_one_and_hold_beyond_the_ends() -> None:
    x = torch.tensor([[[-5.0, -3.0, 0.1], [0.55, 2.9, 7.0]]], dtype=torch.float64)
    found = tent_features(x, 12)
    assert found.shape == (1, 2, 36)
    per = found.reshape(1, 2, 3, 12)
    assert torch.allclose(per.sum(dim=-1), torch.ones(1, 2, 3, dtype=torch.float64))
    assert torch.equal(per[0, 0, 0], per[0, 0, 1]) and torch.equal(per[0, 1, 2], tent_features(torch.full((1, 1, 1), 3.0, dtype=torch.float64), 12)[0, 0])
    assert int((per > 0).sum(dim=-1).max()) <= 2


def test_with_tents_the_readout_adds_a_learned_weight_per_tent_to_the_small_network() -> None:
    found = event_streams([1, 2], 40, 0)
    config = replace(small("raw", found), context=2, measures=(EVENTS[0],), tents=12)
    data = stream_set(found, torch.float64, torch.device("cpu"), config.measures, 5)
    learner = create_learner(config, data, [1, 2], [3e-3, 3e-3], [0.0, 0.0])
    features = torch.randn(2, 3, 2 * config.frame, generator=torch.Generator().manual_seed(2), dtype=torch.float64)
    expected = mlp(layers(learner.params, "readout"), features) + mlp(layers(learner.params, "tents"), tent_features(features, 12))
    assert torch.allclose(readout_of(learner, features), expected, atol=1e-12)
    watch_until(learner, data, 35, budget=1e9)
    assert learner.steps["tents"].max() > 0 and np.array_equal(learner.steps["tents"], learner.steps["readout"])


def test_a_run_with_every_new_option_cut_into_pieces_and_resumed_equals_one_uncut_run(tmp_path: Path) -> None:
    found = event_streams([1, 2], 50, 0)
    config = replace(small("latent", found), context=6, measures=(EVENTS[0],), scale_latent=True, tents=4, decode_now=True)
    data = stream_set(found, torch.float64, torch.device("cpu"), config.measures, 5)
    whole = create_learner(config, data, [1, 2], [1e-3, 3e-4], [0.5, 0.5], readout_rates=[3e-3, 1e-3])
    watch_until(whole, data, 45, budget=1e9)
    part = create_learner(config, data, [1, 2], [1e-3, 3e-4], [0.5, 0.5], readout_rates=[3e-3, 1e-3])
    watch_until(part, data, 25, budget=1e9)
    save_learner(part, tmp_path / "piece")
    resumed = load_learner(tmp_path / "piece", data)
    watch_until(resumed, data, 45, budget=1e9)
    assert np.array_equal(np.nan_to_num(whole.forecasts, nan=-9.0), np.nan_to_num(resumed.forecasts, nan=-9.0))
    assert resumed.latent_seen == whole.latent_seen and torch.equal(resumed.readout_rates, whole.readout_rates)
    for name in whole.params:
        assert torch.equal(whole.params[name], resumed.params[name])


@pytest.mark.parametrize("encoding", ["thermometer", "tents", "fourier"])
def test_range_features_tell_neighbouring_seconds_apart_on_a_range_of_32(encoding: str) -> None:
    units = 33 if encoding == "tents" else 32
    u = torch.tensor([[[17 / 32], [18 / 32]]], dtype=torch.float64)
    found = range_features(u, encoding, units)
    assert found.shape == (1, 2, units)
    assert not torch.allclose(found[0, 0], found[0, 1])
    if encoding == "thermometer":
        assert int(found[0, 1].sum()) - int(found[0, 0].sum()) == 1 and set(found.flatten().tolist()) <= {0.0, 1.0}
    if encoding == "tents":
        assert float(found[0, 0, 17]) == 1.0 and float(found[0, 1, 17]) == 0.0 and float(found[0, 1, 18]) == 1.0
        assert torch.allclose(found.sum(dim=-1), torch.ones(1, 2, dtype=torch.float64))
    if encoding == "fourier":
        k = torch.arange(1, 17, dtype=torch.float64)
        assert torch.allclose(found[0, 0], torch.cat([torch.sin(torch.pi * k * 17 / 32), torch.cos(torch.pi * k * 17 / 32)]))


def test_the_learner_tracks_each_frame_number_s_smallest_and_largest_value_seen_so_far() -> None:
    found = event_streams([1, 2], 40, 0)
    config = replace(small("raw", found), context=2, measures=(EVENTS[0],), encoding="tents", units=5)
    data = stream_set(found, torch.float64, torch.device("cpu"), config.measures, 5)
    learner = create_learner(config, data, [1, 2], [3e-3, 3e-3], [0.0, 0.0])
    watch_until(learner, data, 30, budget=1e9)
    assert np.allclose(learner.lowest, data.host[:, :30].min(axis=(1, 2))) and np.allclose(learner.highest, data.host[:, :30].max(axis=(1, 2)))


def test_with_an_encoding_the_readout_adds_learned_weights_on_each_input_placed_on_its_running_range() -> None:
    found = event_streams([1, 2], 40, 0)
    config = replace(small("raw", found), context=2, measures=(EVENTS[0],), encoding="thermometer", units=8)
    data = stream_set(found, torch.float64, torch.device("cpu"), config.measures, 5)
    learner = create_learner(config, data, [1, 2], [3e-3, 3e-3], [0.0, 0.0])
    watch_until(learner, data, 30, budget=1e9)
    features = torch.randn(2, 3, 2 * config.frame, generator=torch.Generator().manual_seed(5), dtype=torch.float64)
    low, high = readout_range(learner, features)
    mean = torch.tensor(learner.total / learner.seen)
    spread = torch.tensor(np.sqrt(np.maximum(learner.squares / learner.seen - (learner.total / learner.seen) ** 2, 0.0)))
    spread = torch.where(spread > 1e-6, spread, torch.ones_like(spread))
    assert torch.allclose(low, ((torch.tensor(learner.lowest) - mean) / spread).repeat(1, 2), atol=1e-10)
    assert torch.allclose(high, ((torch.tensor(learner.highest) - mean) / spread).repeat(1, 2), atol=1e-10)
    u = ((features - low[:, None, :]) / (high - low).clamp(min=1e-6)[:, None, :]).clamp(0, 1)
    expected = mlp(layers(learner.params, "readout"), features) + mlp(layers(learner.params, "tents"), range_features(u, "thermometer", 8))
    assert torch.allclose(readout_of(learner, features), expected, atol=1e-10)


def test_a_scaled_latent_run_with_range_tents_cut_and_resumed_equals_one_uncut_run(tmp_path: Path) -> None:
    found = event_streams([1, 2], 50, 0)
    config = replace(small("latent", found), context=6, measures=(EVENTS[0],), scale_latent=True, encoding="tents", units=9)
    data = stream_set(found, torch.float64, torch.device("cpu"), config.measures, 5)
    whole = create_learner(config, data, [1, 2], [1e-3, 3e-4], [0.5, 0.5], readout_rates=[3e-3, 1e-3])
    watch_until(whole, data, 45, budget=1e9)
    part = create_learner(config, data, [1, 2], [1e-3, 3e-4], [0.5, 0.5], readout_rates=[3e-3, 1e-3])
    watch_until(part, data, 25, budget=1e9)
    save_learner(part, tmp_path / "piece")
    resumed = load_learner(tmp_path / "piece", data)
    watch_until(resumed, data, 45, budget=1e9)
    assert np.array_equal(np.nan_to_num(whole.forecasts, nan=-9.0), np.nan_to_num(resumed.forecasts, nan=-9.0))
    assert np.array_equal(whole.latent_lowest, resumed.latent_lowest) and np.array_equal(whole.highest, resumed.highest)
