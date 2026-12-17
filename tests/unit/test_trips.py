from __future__ import annotations

import copy
import gzip
import json
from pathlib import Path

import numpy as np
import pytest

from src.world.quote_check import BINS, error_table, recalibrated_error
from src.world.trips import FEATURES, FORBIDDEN_INPUTS, TARGETS, JsonObject, as_object, features_of, load_trips, matrix, split_trips

AIR = {"condition": "clear", "intensity": 0.2, "temperature": 3.5, "windSpeed": 6.0, "windGust": 9.0, "windToward": [1, 0],
       "rain": 0.0, "snow": 0.0, "visibility": 9000.0, "thunder": False, "freezing": False, "wet": 0.1, "snowCover": 0.0,
       "daylight": 0.7}


def drone_row(identifier: str, seconds: float, quoted: float) -> JsonObject:
    return {
        "id": identifier, "at": 10.0, "site": {"kind": "camp", "city": None, "seed": 1, "scale": 1},
        "machine": {"id": "D1", "kind": "drone", "index": 0, "pose": [0, 5, 0, 0], "charge": 80.0, "recalled": False},
        "fleet": [{"id": "D1", "kind": "drone", "pose": [0, 5, 0, 0], "velocity": [3, 0, 4], "charge": 80.0, "state": "working", "errand": "deliver"},
                  {"id": "D2", "kind": "drone", "pose": [9, 5, 0, 0], "velocity": [0, 0, 0], "charge": 70.0, "state": "working", "errand": None}],
        "order": {"from": [30, 0], "to": [30, 40], "parcel": "delivery_food_bag", "payload": 1.2, "due": 100.0, "placedAt": 9.0,
                  "open": 2, "offer": 1, "placed": "auto"},
        "air": AIR, "candidates": [{"vehicle": "D1", "value": 99.0, "reason": None, "features": {"seconds": quoted}}],
        "action": {"vehicle": "D1", "route": [[[30, 5, 0], [30, 2, 0]], [[30, 6, 40], [30, 2, 40]]]},
        "quote": {"seconds": quoted, "energy": 9.0, "legs": [{"seconds": quoted / 2, "energy": 2.0}, {"seconds": quoted / 2, "energy": 2.0}]},
        "outcome": {"outcome": "delivered", "delivered": True, "reason": None, "stamps": [10, 15, 18, 25, 28], "seconds": seconds,
                    "energy": 3.5, "distance": 70.0,
                    "legs": [{"distance": 30.0, "energy": 1.5, "seconds": seconds / 2, "waits": {"start": 0, "hold": 0, "handling": 3}},
                             {"distance": 40.0, "energy": 2.0, "seconds": seconds / 2, "waits": {"start": 0, "hold": 0, "handling": 3}}]},
        "status": "delivered",
    }


def with_order(row: JsonObject, identifier: str, **changes: object) -> JsonObject:
    return {**row, "id": identifier, "order": {**as_object(row["order"]), **changes}}


def write_episode(path: Path, seed: int, rows: list[JsonObject], place: str = "camp", simulator: str = "a" * 64, explore: float = 0.0, moves: float = 0.0) -> None:
    episode = {"schema": "minimac.trips.v1", "meta": {"machine": "drone", "kind": place, "city": None, "seed": seed, "simulator": simulator, "explore": explore, "moves": moves,
                                                     "scale": 1.0, "units": "metres"},
               "decisions": rows, "excluded": {}, "tracks": {}}
    with gzip.open(path, "wt") as handle:
        json.dump(episode, handle)


def test_only_delivered_first_offer_automatic_orders_become_trips(tmp_path: Path) -> None:
    kept = drone_row("S1", 30.0, 24.0)
    reoffered = with_order(kept, "S2", offer=2)
    clicked = with_order(kept, "S3", placed="click")
    failed = copy.deepcopy(kept) | {"id": "S4", "status": "failed"}
    write_episode(tmp_path / "drone-camp-1.json.gz", 1, [kept, reoffered, clicked, failed])
    trips = load_trips(tmp_path.glob("*.json.gz"))
    assert [t.row["id"] for t in trips] == ["S1"]
    assert trips[0].targets[:2] == (30.0, 3.5)
    assert trips[0].quote == (24.0, 4.0), "the quote compared is the two legs, not the way home the rover's quote also prices"


def test_the_features_are_facts_and_never_the_planner_quote() -> None:
    row = drone_row("S1", 30.0, 24.0)
    values = dict(zip(FEATURES, features_of(row), strict=True))
    assert values["drone"] == 1.0 and values["rover"] == 0.0
    assert values["first_length"] == pytest.approx(30.0 + 3.0)
    assert values["first_climb"] == pytest.approx(0.0)
    assert values["second_climb"] == pytest.approx(4.0)
    assert values["speed_now"] == pytest.approx(5.0)
    assert values["free_machines"] == 1.0
    assert values["due_in"] == pytest.approx(90.0)
    assert values["windSpeed"] == 6.0 and values["temperature"] == 3.5
    changed = copy.deepcopy(row)
    changed["quote"] = {"seconds": 999.0, "energy": 99.0, "legs": [{"seconds": 1, "energy": 1}, {"seconds": 1, "energy": 1}]}
    changed["candidates"] = [{"vehicle": "D1", "value": 1.0, "reason": None, "features": {"seconds": 1.0}}]
    assert features_of(changed) == features_of(row)
    assert all(not any(word in name.lower() for word in ("quote", "bid", "value")) for name in FEATURES)
    assert len(FORBIDDEN_INPUTS) >= 4 and len(TARGETS) == 6


def test_the_quote_table_reports_bias_error_and_a_recalibration_fitted_on_training_seeds_only(tmp_path: Path) -> None:
    for seed in range(1, 11):
        rows = [drone_row(f"S{k}", 30.0 + k + seed, 24.0 + k + seed) for k in range(1, 6)]
        write_episode(tmp_path / f"drone-camp-{seed}.json.gz", seed, rows)
    trips = load_trips(tmp_path.glob("*.json.gz"))
    table = error_table(trips)
    seconds = table["drone"]["all"]["seconds"]
    assert seconds["n"] == 50
    assert seconds["bias"] == pytest.approx(6.0)
    assert seconds["mae"] == pytest.approx(6.0)
    assert set(table["drone"]) >= {"all", *(f"{name}:{label}" for name, bins in BINS.items() for label, _, _ in bins if name != "people")}
    split = split_trips(trips, held_places=("nowhere",))
    fixed = recalibrated_error(split.train, split.seeds)
    assert fixed["seconds"]["mae"] == pytest.approx(0.0, abs=1e-9)
    assert matrix(split.train, "features").shape == (40, len(FEATURES))
    assert np.isfinite(matrix(trips, "targets")).all()


def test_several_places_can_be_held_out_together(tmp_path: Path) -> None:
    for place in ("camp", "coast", "canyon"):
        for seed in (1, 5):
            write_episode(tmp_path / f"drone-{place}-{seed}.json.gz", seed, [drone_row("S1", 30.0, 24.0)], place)
    trips = load_trips(tmp_path.glob("*.json.gz"))
    split = split_trips(trips, held_places=("coast", "canyon"))
    assert sorted({t.place for t in split.place}) == ["canyon", "coast"]
    assert [(t.place, t.seed) for t in split.train] == [("camp", 1)]
    assert [(t.place, t.seed) for t in split.seeds] == [("camp", 5)]


def test_a_shard_that_mixes_simulator_versions_or_exploration_shares_is_refused(tmp_path: Path) -> None:
    write_episode(tmp_path / "drone-camp-1.json.gz", 1, [drone_row("S1", 30.0, 24.0)])
    write_episode(tmp_path / "drone-camp-2.json.gz", 2, [drone_row("S1", 30.0, 24.0)], simulator="b" * 64)
    with pytest.raises(ValueError, match="simulator"):
        load_trips(tmp_path.glob("*.json.gz"))
    (tmp_path / "drone-camp-2.json.gz").unlink()
    write_episode(tmp_path / "drone-camp-3.json.gz", 3, [drone_row("S1", 30.0, 24.0)], explore=0.3)
    with pytest.raises(ValueError, match="explore"):
        load_trips(tmp_path.glob("*.json.gz"))
    (tmp_path / "drone-camp-3.json.gz").unlink()
    write_episode(tmp_path / "drone-camp-4.json.gz", 4, [drone_row("S1", 30.0, 24.0)], moves=0.3)
    with pytest.raises(ValueError, match="moves"):
        load_trips(tmp_path.glob("*.json.gz"))


def test_a_shard_without_its_scale_and_units_in_the_header_is_refused(tmp_path: Path) -> None:
    episode = {"schema": "minimac.trips.v1", "meta": {"machine": "drone", "kind": "camp", "city": None, "seed": 1, "simulator": "a" * 64},
               "decisions": [drone_row("S1", 30.0, 24.0)], "excluded": {}, "tracks": {}}
    with gzip.open(tmp_path / "drone-camp-1.json.gz", "wt") as handle:
        json.dump(episode, handle)
    with pytest.raises(ValueError, match="metres"):
        load_trips(tmp_path.glob("*.json.gz"))
