from __future__ import annotations

import numpy as np

from src.world.heads import fit_head, fit_ridge, fit_scaler, mae
from src.world.trips import Trip, features_of
from src.world.trunk_text import situation_text
from tests.unit.test_trips import drone_row


def trip_from(row: dict[str, object]) -> Trip:
    return Trip(machine="drone", place="camp", seed=1, features=features_of(row), targets=(0.0,) * 6, quote=(0.0, 0.0),
                conditions={}, row=row)


def test_the_situation_text_reads_facts_and_never_the_quote() -> None:
    plain = drone_row("S1", 30.0, 24.0)
    requoted = drone_row("S1", 30.0, 777.0)
    text = situation_text(trip_from(plain))
    assert text == situation_text(trip_from(requoted))
    assert "777" not in situation_text(trip_from(requoted))
    assert text.startswith("Drone delivery. Charge 80 percent. Parcel 1.2 kg.")
    assert "wind 6.0 m/s gusting 9.0" in text


def test_the_scaler_comes_from_the_rows_it_is_given_and_leaves_constant_columns_unscaled() -> None:
    values = np.array([[1.0, 5.0], [3.0, 5.0]])
    scaler = fit_scaler(values)
    assert np.allclose(scaler.mean, [2.0, 5.0])
    assert np.allclose(scaler.scale, [1.0, 1.0])
    assert np.allclose(scaler.invert(scaler.apply(values)), values)


def test_the_head_learns_a_measured_relation_better_than_the_training_mean() -> None:
    generator = np.random.default_rng(5)
    x = generator.uniform(-1, 1, size=(600, 3))
    y = np.stack([3 * x[:, 0] - 2 * x[:, 1] + 0.05 * generator.normal(size=600), np.abs(x[:, 2])], axis=1)
    groups = list(range(600))
    fitted = fit_head(x[:500], y[:500], groups[:500], epochs=120)
    learned = mae(fitted.predict(x[500:]), y[500:])
    baseline = mae(np.repeat(y[:500].mean(axis=0, keepdims=True), 100, axis=0), y[500:])
    assert learned[0] < 0.25 * baseline[0]
    assert learned[1] < 0.5 * baseline[1]


def test_the_ridge_probe_picks_its_penalty_on_held_back_groups_and_recovers_a_linear_relation() -> None:
    generator = np.random.default_rng(9)
    x = generator.normal(size=(400, 40))
    y = np.stack([x[:, 0] - 0.5 * x[:, 1], x[:, 2]], axis=1) + 0.01 * generator.normal(size=(400, 2))
    groups = [k % 10 for k in range(400)]
    fitted = fit_ridge(x[:300], y[:300], groups[:300])
    assert fitted.penalty in (1e-3, 1e-2, 1e-1, 1.0, 10.0, 100.0, 1000.0, 10000.0)
    assert max(mae(fitted.predict(x[300:]), y[300:])) < 0.05
