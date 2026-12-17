from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import torch

from scripts.random_map_states import FACTS, HIDDEN, SEEDS, WIDTH, map_for, scale_from, states_for
from src.world.jepa import Encoder


def lessons(rows: list[list[float]], kind: str = "drone") -> list[dict[str, object]]:
    return [{"key": f"camp-1-S{k}-D1", "kind": kind, "b": row} for k, row in enumerate(rows)]


def runs(path: Path, rows: list[list[float]]) -> Path:
    path.write_text(json.dumps([{"place": "camp", "seed": 1, "lessons": lessons(rows)}]))
    return path


def test_the_map_is_the_studys_untrained_encoder_at_the_page_width_and_the_named_seeds() -> None:
    assert (FACTS, WIDTH, HIDDEN, SEEDS) == (14, 896, 256, (1, 2, 3, 4, 5))
    torch.manual_seed(3)
    expected = Encoder(FACTS, WIDTH, HIDDEN)
    found = map_for(3)
    for (name, mine), (_, theirs) in zip(found.state_dict().items(), expected.state_dict().items()):
        assert torch.equal(mine, theirs), name


def test_seeds_give_different_maps_and_one_seed_the_same_map_twice() -> None:
    first, again, other = map_for(1), map_for(1), map_for(2)
    weights = [m.state_dict()["net.0.weight"] for m in (first, again, other)]
    assert torch.equal(weights[0], weights[1])
    assert not torch.equal(weights[0], weights[2])


def test_the_scale_comes_from_the_tuning_offers_and_a_fact_that_never_varies_keeps_unit_scale(tmp_path: Path) -> None:
    rows = [[float(k), 5.0, *([0.0] * 12)] for k in range(4)]
    mean, scale = scale_from(runs(tmp_path / "tuning.json", rows))
    assert np.allclose(mean[:2], [1.5, 5.0])
    assert np.isclose(scale[0], np.std([0.0, 1.0, 2.0, 3.0]))
    assert scale[1] == 1.0


def test_each_offer_gets_a_state_as_wide_as_minimac_s_from_its_own_facts_only(tmp_path: Path) -> None:
    tuning = runs(tmp_path / "tuning.json", [[float(k + f) for f in range(FACTS)] for k in range(6)])
    same, other = [float(f) for f in range(FACTS)], [float(f * 2) for f in range(FACTS)]
    scored = runs(tmp_path / "scored.json", [same, other, same])
    states = states_for(1, scale_from(tuning), scored)
    assert [s["key"] for s in states] == ["camp-1-S0-D1", "camp-1-S1-D1", "camp-1-S2-D1"]
    widths = {len(s["B"]) for s in states if isinstance(s["B"], list)}
    assert widths == {WIDTH}
    assert states[0]["B"] == states[2]["B"]
    assert states[0]["B"] != states[1]["B"]
    assert all(s["A"] is None for s in states)


def test_a_state_is_rounded_to_five_significant_digits_as_minimac_s_states_are(tmp_path: Path) -> None:
    tuning = runs(tmp_path / "tuning.json", [[float(k + f) for f in range(FACTS)] for k in range(6)])
    scored = runs(tmp_path / "scored.json", [[float(f) for f in range(FACTS)]])
    state = states_for(2, scale_from(tuning), scored)[0]["B"]
    assert isinstance(state, list)
    assert all(float(f"{v:.5g}") == v for v in state)


def test_an_offer_without_fourteen_facts_is_refused(tmp_path: Path) -> None:
    tuning = runs(tmp_path / "tuning.json", [[float(k + f) for f in range(FACTS)] for k in range(6)])
    scored = runs(tmp_path / "scored.json", [[1.0, 2.0]])
    try:
        states_for(1, scale_from(tuning), scored)
    except ValueError as error:
        assert "14" in str(error)
    else:
        raise AssertionError("an offer with two facts was mapped")
