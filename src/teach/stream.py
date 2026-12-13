"""Pack lessons into training rows and lay out a matched control and lesson arm for train_stream."""
from __future__ import annotations

import hashlib
import json
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from pathlib import Path

import torch

ROW = 257
STORED_ROWS = 8


@dataclass(frozen=True)
class Piece:
    lesson: str
    start: int
    tokens: int
    whole: bool


@dataclass(frozen=True)
class Packed:
    row: torch.Tensor
    pieces: tuple[Piece, ...]


def pack(lessons: Iterable[tuple[str, list[int]]], row: int = ROW) -> Iterator[Packed]:
    ids: list[int] = []
    pieces: list[Piece] = []
    for ident, tokens in lessons:
        if len(tokens) > row:
            raise ValueError(f"Lesson {ident} has {len(tokens)} tokens, more than one row")
        room = row - len(ids)
        if len(tokens) <= room:
            pieces.append(Piece(ident, len(ids), len(tokens), True))
            ids.extend(tokens)
        else:
            pieces.append(Piece(ident, len(ids), room, False))
            ids.extend(tokens[:room])
        if len(ids) == row:
            yield Packed(torch.tensor(ids, dtype=torch.int32), tuple(pieces))
            ids, pieces = [], []


def slots(per_step: int, width: int = STORED_ROWS) -> tuple[int, ...]:
    if not 1 <= per_step < width:
        raise ValueError(f"Lesson rows per step must be between 1 and {width - 1}")
    return tuple(round((i + 1) * width / per_step) - 1 for i in range(per_step))


def per_step(share: float, width: int = STORED_ROWS) -> int:
    count = share * width
    if abs(count - round(count)) > 1e-9:
        raise ValueError(f"A share of {share} does not give a whole number of rows out of {width}")
    return int(round(count))


def arms(general: torch.Tensor, lessons: torch.Tensor, count: int,
         width: int = STORED_ROWS) -> tuple[torch.Tensor, torch.Tensor, tuple[int, ...]]:
    if lessons.ndim != 2 or general.ndim != 2 or lessons.size(1) != general.size(1):
        raise ValueError("Rows must be two-dimensional with the same length")
    if len(lessons) % count:
        raise ValueError("Lesson rows must fill whole steps")
    steps = len(lessons) // count
    if len(general) != steps * width:
        raise ValueError(f"Need {steps * width} general rows for {steps} steps")
    places = slots(count, width)
    control = general.reshape(steps, width, -1).clone()
    taught = control.clone()
    for step in range(steps):
        for j, place in enumerate(places):
            taught[step, place] = lessons[step * count + j]
    return control.contiguous(), taught.contiguous(), places


def file_sha256(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def write_stream(folder: Path, stream: torch.Tensor, validation: dict[str, torch.Tensor],
                 wide: dict[str, torch.Tensor], details: dict[str, object]) -> str:
    if stream.ndim != 3 or stream.dtype != torch.int32 or stream.shape[1:] != (STORED_ROWS, ROW) or not len(stream):
        raise ValueError("A stream is a nonempty int32 tensor of shape (steps, 8, 257)")
    folder.mkdir(parents=True, exist_ok=False)
    target = folder / "batches.pt"
    torch.save({"stream": stream, "validation": validation, "validation_wide": wide}, target)
    digest = file_sha256(target)
    with (folder / "manifest.json").open("x", encoding="utf-8") as out:
        out.write(json.dumps({**details, "sha256": digest}, indent=2, allow_nan=False) + "\n")
    return digest


def read_stream(folder: Path, vocabulary: int) -> torch.Tensor:
    manifest = json.loads((folder / "manifest.json").read_text())
    if manifest["sha256"] != file_sha256(folder / "batches.pt"):
        raise ValueError("Stream changed since its manifest was written")
    stream: torch.Tensor = torch.load(folder / "batches.pt", weights_only=True, map_location="cpu")["stream"]
    if (stream.ndim != 3 or stream.dtype != torch.int32 or stream.shape[1:] != (STORED_ROWS, ROW)
            or stream.min() < 0 or stream.max() >= vocabulary):
        raise ValueError("Invalid packed stream")
    return stream
