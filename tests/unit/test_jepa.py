from __future__ import annotations

import gzip
import json
from pathlib import Path

import numpy as np
import pytest
import torch

from src.world.jepa import Encoder, effective_rank, ema_update, frozen_copy, sigreg, unit_directions, visreg
from src.world.motion import ACTION_FIELDS, frame_inputs, load_motion, windows


def samples() -> tuple[torch.Tensor, torch.Tensor]:
    generator = torch.Generator().manual_seed(3)
    return torch.randn(512, 16, generator=generator), unit_directions(16, 64, generator)


def test_sigreg_is_small_for_an_isotropic_gaussian_and_large_for_a_shrunk_or_collapsed_embedding() -> None:
    z, directions = samples()
    gaussian = float(sigreg(z, directions))
    assert gaussian < float(sigreg(0.1 * z, directions)) / 10
    assert gaussian < float(sigreg(torch.zeros_like(z) + 0.3, directions)) / 10


def test_visreg_is_small_for_an_isotropic_gaussian_and_large_for_a_shrunk_or_collapsed_embedding() -> None:
    z, directions = samples()
    gaussian = float(visreg(z, directions))
    assert gaussian < 0.1
    assert float(visreg(0.1 * z, directions)) > 5 * gaussian
    assert float(visreg(torch.zeros_like(z) + 0.3, directions)) > 5 * gaussian


def test_the_ema_target_moves_a_fixed_share_toward_the_online_encoder() -> None:
    online = Encoder(4, latent=2, width=8)
    target = frozen_copy(online)
    with torch.no_grad():
        for parameter in online.parameters():
            parameter.add_(1.0)
    before = [p.clone() for p in target.parameters()]
    ema_update(target, online, momentum=0.9)
    for kept, old, moving in zip(target.parameters(), before, online.parameters(), strict=True):
        assert torch.allclose(kept, 0.9 * old + 0.1 * moving)
        assert not kept.requires_grad


def test_effective_rank_counts_the_directions_an_embedding_uses() -> None:
    z, _ = samples()
    assert effective_rank(z) > 14
    assert effective_rank(z[:, :1] @ torch.ones(1, 16)) < 1.01
    assert effective_rank(torch.zeros(10, 4)) == 0.0


FIELDS = ["t", "speed", "accel", "heading", "turn", "stage", "crossing_change", "people_near", "n0_kind", "n0_f"]


def write_motion(path: Path, city: str, seed: int, rows: list[list[float]]) -> None:
    episode = {"meta": {"units": "metres", "scale": 0.25, "city": city, "kind": "city", "seed": seed, "senseFields": FIELDS,
                        "sensePrivileged": ["crossing_change"]}, "motion": {"R1": rows}}
    with gzip.open(path, "wt") as handle:
        json.dump(episode, handle)


def test_motion_windows_leave_out_privileged_fields_and_take_the_next_seconds_moves_as_actions(tmp_path: Path) -> None:
    rows = [[t, 1.0 + t, 0.1 * t, 0.5, 0.01 * t, 1 if t < 15 else 0, 30 - t, t % 3, 1 if t % 2 else 0, 2.0] for t in range(20)]
    write_motion(tmp_path / "rover-boston-1.json.gz", "boston", 1, rows)
    motion = load_motion(tmp_path.glob("*.json.gz"))
    frames = frame_inputs(motion.sequences[0].rows, motion.fields, motion.privileged)
    assert frames.shape[1] == 5 + 9 + 3
    assert not np.any(np.isclose(frames[:, :5], 30.0 - np.arange(20)[:, None]).all(axis=0))
    w = windows(motion, context=4, ahead=3)
    assert w.anchors.tolist() == list(range(3, 15))
    assert w.places == ["boston"] * 12
    first = w.actions(w.anchors[:1])[0]
    assert first.shape == (3, len(ACTION_FIELDS))
    assert first[:, 0].tolist() == [5.0, 6.0, 7.0]
    assert w.stack(w.anchors[:1]).shape == (1, 4 * frames.shape[1])
    assert np.allclose(w.stack(w.anchors[:1], offset=1), frames[1:5].reshape(1, -1))
    chosen = windows(motion, context=4, ahead=3, actions=("accel",))
    assert np.allclose(chosen.actions(chosen.anchors[:1])[0].ravel(), [0.4, 0.5, 0.6])


def test_motion_from_an_episode_not_in_metres_is_refused(tmp_path: Path) -> None:
    episode = {"meta": {"units": "units", "senseFields": FIELDS}, "motion": {}}
    with gzip.open(tmp_path / "rover-boston-1.json.gz", "wt") as handle:
        json.dump(episode, handle)
    with pytest.raises(ValueError, match="metres"):
        load_motion(tmp_path.glob("*.json.gz"))
