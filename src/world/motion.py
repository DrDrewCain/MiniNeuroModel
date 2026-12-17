from __future__ import annotations

import gzip
import json
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from .trips import JsonObject, Matrix, as_list, as_number, as_object

DROPPED = ("t", "heading")
STAGES = 9
NEIGHBOUR_KINDS = 3
ACTION_FIELDS = ("speed", "accel", "turn")
MOVING_STAGES = (1, 3, 7)


@dataclass(frozen=True)
class Sequence_:
    place: str
    seed: int
    machine: str
    rows: Matrix


@dataclass(frozen=True)
class MotionSet:
    fields: tuple[str, ...]
    privileged: tuple[str, ...]
    sequences: list[Sequence_]


@dataclass(frozen=True)
class Windows:
    frames: Matrix
    moves: Matrix
    raw: Matrix
    anchors: np.ndarray
    places: list[str]
    seeds: np.ndarray
    context: int
    ahead: int

    def stack(self, anchors: np.ndarray, offset: int = 0) -> Matrix:
        steps = np.arange(-self.context + 1, 1) + offset
        out: Matrix = self.frames[anchors[:, None] + steps[None, :]].reshape(len(anchors), -1)
        return out

    def actions(self, anchors: np.ndarray) -> Matrix:
        out: Matrix = self.moves[anchors[:, None] + np.arange(1, self.ahead + 1)[None, :]]
        return out


def read_episode(path: Path) -> JsonObject:
    with gzip.open(path, "rt") as handle:
        return as_object(json.load(handle))


def strings(value: object) -> tuple[str, ...]:
    return tuple(str(item) for item in as_list(value))


def load_motion(paths: Iterable[Path]) -> MotionSet:
    fields: tuple[str, ...] | None = None
    privileged: tuple[str, ...] = ()
    sequences: list[Sequence_] = []
    for path in sorted(paths):
        episode = read_episode(path)
        meta = as_object(episode.get("meta"))
        if meta.get("units") != "metres":
            raise ValueError(f"{path.name} is not recorded in metres")
        names = strings(meta.get("senseFields"))
        if fields is not None and names != fields:
            raise ValueError(f"{path.name} senses different fields from earlier episodes")
        fields, privileged = names, strings(meta.get("sensePrivileged", []))
        place = str(meta.get("city") or meta.get("kind"))
        seed = int(as_number(meta.get("seed")))
        for machine, rows in as_object(episode.get("motion")).items():
            table = np.array([[as_number(v) for v in as_list(row)] for row in as_list(rows)], dtype=np.float64)
            sequences.append(Sequence_(place=place, seed=seed, machine=machine, rows=table.reshape(-1, len(names))))
    if fields is None:
        raise ValueError("No motion episodes found")
    return MotionSet(fields=fields, privileged=privileged, sequences=sequences)


def input_columns(fields: Sequence[str], privileged: Sequence[str]) -> list[int]:
    return [k for k, name in enumerate(fields) if name not in DROPPED and name not in privileged and name != "stage" and not name.endswith("_kind")]


def frame_inputs(rows: Matrix, fields: Sequence[str], privileged: Sequence[str]) -> Matrix:
    plain = rows[:, input_columns(fields, privileged)]
    stage = np.eye(STAGES)[np.clip(rows[:, fields.index("stage")].astype(int), 0, STAGES - 1)]
    kinds = [fields.index(name) for name in fields if name.endswith("_kind")]
    slots = [np.eye(NEIGHBOUR_KINDS + 1)[np.clip(rows[:, k].astype(int), 0, NEIGHBOUR_KINDS)][:, 1:] for k in kinds]
    out: Matrix = np.concatenate([plain, stage, *slots], axis=1)
    return out


def windows(motion: MotionSet, context: int = 4, ahead: int = 8, every: int = 1, actions: Sequence[str] = ACTION_FIELDS) -> Windows:
    fields = motion.fields
    stage, chosen = fields.index("stage"), [fields.index(name) for name in actions]
    frames, moves, raws, anchors, places, seeds = [], [], [], [], [], []
    offset = 0
    for seq in motion.sequences:
        frames.append(frame_inputs(seq.rows, fields, motion.privileged))
        moves.append(seq.rows[:, chosen])
        raws.append(seq.rows)
        moving = np.isin(seq.rows[:, stage].astype(int), MOVING_STAGES)
        for t in range(context - 1, len(seq.rows) - ahead - 1, every):
            if moving[t]:
                anchors.append(offset + t)
                places.append(seq.place)
                seeds.append(seq.seed)
        offset += len(seq.rows)
    return Windows(frames=np.concatenate(frames), moves=np.concatenate(moves), raw=np.concatenate(raws), anchors=np.array(anchors, dtype=np.int64),
                   places=places, seeds=np.array(seeds), context=context, ahead=ahead)
