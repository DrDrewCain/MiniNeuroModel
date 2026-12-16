from __future__ import annotations

import numpy as np
import torch

from src.world.latent_health import (FIRST_SETTINGS, Health, Setting, chosen_setting, encoder_weights, fit_pca, healthy, last_setting, mean_r2, rounded_rows,
                                     second_settings)


def health(setting: Setting, rank: float, present: float, raw: float = 0.8) -> Health:
    return Health(setting=setting, rank=rank, present=present, raw_present=raw)


def test_healthy_needs_rank_sixteen_and_nine_tenths_of_the_raw_present() -> None:
    assert healthy(health(FIRST_SETTINGS[0], 16.0, 0.73))
    assert not healthy(health(FIRST_SETTINGS[0], 15.9, 0.80))
    assert not healthy(health(FIRST_SETTINGS[0], 30.0, 0.71))


def test_the_weights_counted_match_the_worker_table() -> None:
    assert encoder_weights(Setting(context=4, width=256, latent=64, weight=0.05)) == 180_800
    assert encoder_weights(Setting(context=4, width=512, latent=128, weight=0.2)) == 525_440
    assert encoder_weights(Setting(context=1, width=256, latent=64, weight=0.2)) == 107_072


def test_the_first_three_settings_vary_only_the_regulariser() -> None:
    assert [s.weight for s in FIRST_SETTINGS] == [0.05, 0.2, 0.5]
    assert {(s.context, s.width, s.latent) for s in FIRST_SETTINGS} == {(4, 256, 64)}


def test_the_second_group_keeps_the_best_regulariser_among_those_with_enough_rank() -> None:
    first = [health(FIRST_SETTINGS[0], 30.0, 0.70), health(FIRST_SETTINGS[1], 12.0, 0.75), health(FIRST_SETTINGS[2], 20.0, 0.60)]
    second = second_settings(first)
    assert {s.weight for s in second} == {0.05}
    assert {(s.context, s.width, s.latent) for s in second} == {(4, 256, 128), (4, 512, 128), (2, 256, 64), (1, 256, 64)}


def test_without_enough_rank_the_second_group_keeps_the_highest_present() -> None:
    first = [health(FIRST_SETTINGS[0], 3.0, 0.40), health(FIRST_SETTINGS[1], 5.0, 0.55), health(FIRST_SETTINGS[2], 4.0, 0.50)]
    assert {s.weight for s in second_settings(first)} == {0.2}


def test_the_last_setting_joins_the_better_size_change_with_the_better_context_change() -> None:
    first = [health(FIRST_SETTINGS[0], 30.0, 0.70), health(FIRST_SETTINGS[1], 30.0, 0.60), health(FIRST_SETTINGS[2], 30.0, 0.50)]
    found = {(s.context, s.width, s.latent): s for s in second_settings(first)}
    second = [health(found[(4, 256, 128)], 30.0, 0.71), health(found[(4, 512, 128)], 30.0, 0.74), health(found[(2, 256, 64)], 30.0, 0.66),
              health(found[(1, 256, 64)], 30.0, 0.69)]
    assert last_setting(first + second) == Setting(context=1, width=512, latent=128, weight=0.05)


def test_the_choice_is_the_healthy_setting_with_the_highest_present_and_fewer_weights_break_near_ties() -> None:
    small, large = Setting(4, 256, 64, 0.2), Setting(4, 512, 128, 0.2)
    assert chosen_setting([health(small, 20.0, 0.745), health(large, 40.0, 0.75)]) == small
    assert chosen_setting([health(small, 20.0, 0.73), health(large, 40.0, 0.75)]) == large
    assert chosen_setting([health(small, 10.0, 0.80), health(large, 40.0, 0.70)]) is None


def test_mean_r2_is_one_for_a_perfect_fit_and_skips_constant_facts() -> None:
    facts = np.stack([np.arange(10.0), np.full(10, 3.0)], axis=1)
    assert mean_r2(facts, facts) == 1.0
    assert mean_r2(facts.mean(0) + 0 * facts, facts) == 0.0


def test_rounding_to_eight_bits_keeps_each_weight_within_half_a_step_of_its_row() -> None:
    weight = torch.tensor([[1.0, -0.5, 0.25], [0.01, 0.02, -0.04]])
    rounded = rounded_rows(weight)
    steps = weight.abs().amax(dim=1, keepdim=True) / 127
    assert torch.all((rounded - weight).abs() <= steps / 2 + 1e-9)
    assert torch.allclose(rounded[:, 0].abs().max(), torch.tensor(1.0))
    assert len(torch.unique(torch.round(rounded[0] / steps[0]))) == 3


def test_pca_finds_the_planted_directions_and_cuts_to_the_width_asked() -> None:
    rng = np.random.default_rng(3)
    hidden = rng.normal(size=(2000, 2)) * np.array([5.0, 3.0])
    mixing = np.linalg.qr(rng.normal(size=(6, 6)))[0][:2]
    rows = hidden @ mixing + 0.01 * rng.normal(size=(2000, 6))
    pca = fit_pca(rows, 2)
    projected = pca.apply(rows)
    assert projected.shape == (2000, 2)
    assert mean_r2(projected @ np.linalg.lstsq(projected, hidden, rcond=None)[0], hidden) > 0.999


def test_each_fact_gets_its_own_r2_and_a_constant_fact_gets_none() -> None:
    from src.world.latent_health import fact_r2

    measured = np.stack([np.arange(10.0), np.full(10, 3.0), np.arange(10.0) ** 2], axis=1)
    predicted = measured.copy()
    predicted[:, 2] = measured[:, 2].mean()
    found = fact_r2(predicted, measured)
    assert found[0] == 1.0 and found[1] is None and found[2] == 0.0
