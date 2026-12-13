"""Read two pinned UCI robot recordings without extracting or executing archive contents."""
from __future__ import annotations

import csv
import json
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

from src.continual.sensor_stream import SONAR, WRENCH, Frame, SensorModel, Stream

ROOT = Path(__file__).resolve().parents[1] / "data" / "robots-10"
ARCHIVES = {
    SONAR: ("scitos.zip", "7c1a3838be678585570fa7fa675217ee626b3aa277bb187dde627418b5e95ed2"),
    WRENCH: ("assembly.zip", "cdfbe0b260f4a21c5249fe0da4b1baf4041959663a9182253885ee1f41a4568e"),
}
# Data-only copies in the portable lab omit binaries and redundant alternative representations.
DATA_ONLY = {
    SONAR: "54d63a7d8129259588f717de180e7ba75f0f6abd8a0214de1b6f7d3ae79dd197",
    WRENCH: "ce83fc1a7712b4348712d767a9f5df3b8771473a263b54f34552bcd692f50eaf",
}


def read_sonar(archive: ZipFile) -> list[Frame]:
    lines = archive.read("sensor_readings_24.data").decode("ascii").splitlines()
    return [Frame(i, tuple(map(float, row[:-1])), row[-1], i == 0)
            for i, row in enumerate(csv.reader(lines))]


def read_wrench(archive: ZipFile) -> list[Frame]:
    # Several files contain identical 15-frame traces under different failure labels.
    seen: set[tuple[tuple[float, ...], ...]] = set()
    frames: list[Frame] = []
    for part in range(1, 6):
        raw = archive.read(f"lp{part}.data").decode("ascii")
        rows = [row for row in raw.splitlines() if row.strip()]
        if len(rows) % 16:
            raise ValueError("Incomplete assembly episode")
        for i in range(0, len(rows), 16):
            episode = tuple(tuple(map(float, row.split())) for row in rows[i+1:i+16])
            if episode in seen:
                continue
            seen.add(episode)
            for j, sample in enumerate(episode):
                frames.append(Frame(len(frames), sample, boundary=j == 0))
    return frames


def recording(source: str, root: Path = ROOT) -> tuple[SensorModel, list[Frame], list[Frame]]:
    filename, digest = ARCHIVES[source]
    raw = (root / filename).read_bytes()
    if sha256(raw).hexdigest() not in (digest, DATA_ONLY[source]):
        raise ValueError(f"Recording checksum mismatch for {filename}")
    with ZipFile(BytesIO(raw)) as archive:
        frames = read_sonar(archive) if source == SONAR else read_wrench(archive)
    for frame in frames:
        frame.validate(source)
    unit = 1 if source == SONAR else 15
    split = len(frames) // (4 * unit) * unit
    initial = SensorModel(source)
    if source == SONAR:
        initial = SensorModel.restore(json.loads((root / "readout.json").read_bytes())["initial"])
        if initial.source != SONAR or not initial.base_sha256 or initial.revision != 0:
            raise ValueError("Expected the MiniMac sonar readout before training")
    return initial, frames[:split], frames[split:]


def load(source: str, root: Path = ROOT) -> tuple[SensorModel, list[Frame]]:
    initial, prefix, frames = recording(source, root)
    warm = Stream(initial)
    for frame in prefix:
        warm.ingest(frame)
    return warm.active, frames
