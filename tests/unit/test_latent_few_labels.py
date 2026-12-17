from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import torch

from scripts.latent_few_labels import (TrainSet, build_frames, check_moments, encoder_input, fresh_watch, latents, load_train_set, load_watch, split_rows,
                                       watch_piece)
from src.world.latent_health import Setting

SMALL = Setting(context=2, width=16, latent=8, weight=0.2)


def write_cache(folder: Path, name: str, city: str, seed: int, rows: int, width: int = 96) -> np.ndarray:
    rng = np.random.default_rng(seed)
    frames = rng.normal(size=(rows, 12, width)).astype(np.float16)
    np.savez_compressed(folder / f"{name}.npz", frames=frames, paces=np.zeros((rows, 8)), targets=np.zeros((rows, 21)), baselines=np.zeros((rows, 6)),
                        city=np.array(city), seed=np.array(seed), speed_column=np.array(0), pace_column=np.array(1))
    return frames


def small_set(tmp_path: Path) -> TrainSet:
    cache = tmp_path / "cache"
    cache.mkdir()
    for seed in range(1, 9):
        write_cache(cache, f"rover-alpha-{seed}", "alpha", seed, 60)
    build_frames(cache, tmp_path / "out", budget=60.0)
    return load_train_set(tmp_path / "out")


def test_the_training_frames_hold_only_the_training_cities_and_scale_by_the_frame_now(tmp_path: Path) -> None:
    cache = tmp_path / "cache"
    cache.mkdir()
    kept = write_cache(cache, "rover-alpha-1", "alpha", 1, 30)
    write_cache(cache, "rover-boston-1", "boston", 1, 20)
    other = write_cache(cache, "rover-beta-2", "beta", 2, 10)
    build_frames(cache, tmp_path / "out", budget=60.0)
    found = load_train_set(tmp_path / "out")
    assert found.frames.shape == (40, 12, 96)
    assert np.array_equal(np.asarray(found.frames[:30]), kept)
    assert np.array_equal(np.asarray(found.frames[30:]), other)
    assert found.seeds.tolist() == [1] * 30 + [2] * 10
    now = np.concatenate([kept[:, 3], other[:, 3]]).astype(np.float64)
    assert np.allclose(found.mean, now.mean(0), atol=1e-6)


def test_the_rows_that_stop_training_come_only_from_held_back_episodes() -> None:
    seeds = np.repeat(np.arange(1, 15), 10)
    train, check = split_rows(seeds, check_size=5)
    assert np.all(seeds[train] % 7 != 3)
    assert np.all(seeds[check] % 7 == 3)
    assert len(check) == 5


def test_a_short_context_reads_only_the_latest_frames() -> None:
    frames = torch.zeros(3, 12, 96)
    frames[:, 3] = 1.0
    frames[:, 2] = 2.0
    frames[:, 1] = 7.0
    one = encoder_input(frames, context=2, offset=0)
    assert one.shape == (3, 192)
    assert torch.all(one[:, :96] == 2.0) and torch.all(one[:, 96:] == 1.0)
    later = encoder_input(frames, context=2, offset=1)
    assert torch.all(later[:, 96:] == 0.0) and torch.all(later[:, :96] == 1.0)


def test_watching_stops_inside_its_budget_and_resumes_to_the_same_weights(tmp_path: Path) -> None:
    data = small_set(tmp_path)
    train, check = split_rows(data.seeds, check_size=40)
    whole = fresh_watch(SMALL, seed=3)
    assert watch_piece(whole, data, train, check, budget=60.0, checkpoint=tmp_path / "whole.pt", max_steps=30, batch=32, every=10)
    parted = fresh_watch(SMALL, seed=3)
    assert not watch_piece(parted, data, train, check, budget=0.0, checkpoint=tmp_path / "parted.pt", max_steps=30, batch=32, every=10)
    again = load_watch(SMALL, seed=3, checkpoint=tmp_path / "parted.pt")
    assert watch_piece(again, data, train, check, budget=60.0, checkpoint=tmp_path / "parted.pt", max_steps=30, batch=32, every=10)
    assert again.step == whole.step == 30
    for kept, other in zip(again.model.state_dict().values(), whole.model.state_dict().values(), strict=True):
        assert torch.equal(kept, other)
    assert [h["step"] for h in again.history] == [10, 20, 30]


def test_the_untrained_encoder_starts_from_the_same_weights_as_the_trained_one(tmp_path: Path) -> None:
    data = small_set(tmp_path)
    first, second = fresh_watch(SMALL, seed=4), fresh_watch(SMALL, seed=4)
    rows = np.arange(10)
    assert np.array_equal(latents(first.model.encoder, data, rows, SMALL.context), latents(second.model.encoder, data, rows, SMALL.context))


def test_moments_that_do_not_line_up_with_the_cache_are_refused() -> None:
    check_moments("rover-boston-1", cached_rows=12, moment_rows=12)
    with pytest.raises(ValueError, match="rover-boston-1"):
        check_moments("rover-boston-1", cached_rows=12, moment_rows=11)


def test_the_settings_come_in_three_groups_and_end_after_eight() -> None:
    from scripts.latent_few_labels import next_settings
    from src.world.latent_health import FIRST_SETTINGS, Health

    assert next_settings([]) == list(FIRST_SETTINGS)
    first = [Health(setting=s, rank=30.0, present=0.6 + 0.01 * k, raw_present=0.8) for k, s in enumerate(FIRST_SETTINGS)]
    second = next_settings(first)
    assert len(second) == 4 and {s.weight for s in second} == {0.5}
    tried = first + [Health(setting=s, rank=30.0, present=0.6, raw_present=0.8) for s in second]
    last = next_settings(tried)
    assert len(last) == 1
    assert next_settings(tried + [Health(setting=last[0], rank=30.0, present=0.6, raw_present=0.8)]) == []


def still_set(tmp_path: Path) -> TrainSet:
    cache = tmp_path / "still"
    cache.mkdir()
    for seed in range(1, 15):
        rng = np.random.default_rng(seed)
        frames = np.repeat(rng.normal(size=(40, 1, 96)), 12, axis=1).astype(np.float16)
        np.savez_compressed(cache / f"rover-alpha-{seed}.npz", frames=frames, paces=np.zeros((40, 8)), targets=np.zeros((40, 21)), baselines=np.zeros((40, 6)),
                            city=np.array("alpha"), seed=np.array(seed), speed_column=np.array(0), pace_column=np.array(1))
    build_frames(cache, tmp_path / "still-out", budget=60.0)
    return load_train_set(tmp_path / "still-out")


def test_the_probe_reads_facts_one_second_ahead_fitted_on_training_rows_and_checked_on_held_back_rows(tmp_path: Path) -> None:
    from scripts.latent_few_labels import probe_for

    data = still_set(tmp_path)
    probe = probe_for(data, [0, 5, 9])
    assert np.all(data.seeds[probe.fit_rows] % 7 != 3) and np.all(data.seeds[probe.check_rows] % 7 == 3)
    assert np.array_equal(probe.check_facts, np.asarray(data.frames[probe.check_rows, 4][:, [0, 5, 9]], dtype=np.float64))


def test_the_anchor_frame_alone_reaches_the_facts_when_the_scene_stands_still(tmp_path: Path) -> None:
    from scripts.latent_few_labels import anchor_health, probe_for

    data = still_set(tmp_path)
    found = anchor_health(data, probe_for(data, [0, 5, 9, 11, 20, 30, 40]))
    assert found.present > 0.99


def test_the_prediction_part_of_the_loss_is_measured_without_the_regulariser(tmp_path: Path) -> None:
    from scripts.latent_few_labels import prediction_loss

    data = still_set(tmp_path)
    _, check = split_rows(data.seeds, check_size=40)
    run = fresh_watch(SMALL, seed=2)
    with torch.no_grad():
        for parameter in run.model.predictor.net[-1].parameters():
            parameter.zero_()
    assert prediction_loss(run, data, check) < 1e-6


def factor_set(facts_follow_the_largest_variance: bool) -> TrainSet:
    rng = np.random.default_rng(4)
    seeds = np.repeat(np.arange(1, 15), 50)
    n = len(seeds)
    now = np.zeros((n, 96))
    if facts_follow_the_largest_variance:
        factors = rng.normal(size=(n, 3))
        now = factors @ rng.normal(size=(3, 96)) + 0.01 * rng.normal(size=(n, 96))
    else:
        now[:, :7] = rng.normal(size=(n, 7))
        now[:, 7:] = rng.normal(size=(n, 1)) + 0.01 * rng.normal(size=(n, 89))
    frames = np.repeat(now[:, None, :], 12, axis=1)
    return TrainSet(frames=frames, seeds=seeds, pace_column=1, mean=np.zeros(96), scale=np.ones(96))


def test_pca_keeps_the_facts_only_when_they_lie_along_the_largest_variance() -> None:
    from scripts.latent_few_labels import pca_health, probe_for

    kept = factor_set(True)
    assert pca_health(kept, probe_for(kept, list(range(7))), 3)["present"] > 0.95
    lost = factor_set(False)
    assert pca_health(lost, probe_for(lost, list(range(7))), 1)["present"] < 0.05


def test_the_ceilings_give_raw_pca_and_anchor_on_the_same_probe(tmp_path: Path) -> None:
    from scripts.latent_few_labels import BEST, ceilings, probe_for, raw_rows

    data = still_set(tmp_path)
    columns = [0, 5, 9, 11, 20, 30, 40]
    found = ceilings(data, columns, fresh_watch(BEST, 2), fresh_watch(BEST, 1))
    probe = probe_for(data, columns)
    assert found["raw_present"] == probe.present(raw_rows(data, probe.fit_rows), raw_rows(data, probe.check_rows))
    pca = found["pca"]
    assert isinstance(pca, dict) and set(pca) == {"64", "128", "256"}
    assert set(found) == {"raw_present", "pca", "anchor_frame", "prediction_loss", "against_copy"}


def test_a_predictor_that_copies_scores_exactly_one_against_copying_when_the_scene_moves(tmp_path: Path) -> None:
    from scripts.latent_few_labels import BEST, against_copy

    data = small_set(tmp_path)
    copying = fresh_watch(BEST, 2)
    with torch.no_grad():
        for parameter in copying.model.predictor.net[-1].parameters():
            parameter.zero_()
    found = against_copy(copying, data, np.arange(64))
    assert found["copy"] > 0 and found["against_copy"] == pytest.approx(1.0)
