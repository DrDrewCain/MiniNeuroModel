"""Speech sentence pool, voices, held-out splits, LibriSpeech listings and the deterministic training stream."""
from __future__ import annotations

import hashlib
import random
import re
from collections.abc import Sequence
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from src.speech.text import normalise

NOVELTY = frozenset({"Bad News", "Bahh", "Bells", "Boing", "Bubbles", "Cellos", "Wobble", "Good News", "Jester",
                     "Organ", "Superstar"})
HELD_OUT_VOICES = frozenset({"Kathy", "Moira", "Rishi", "Sandy"})
VOICE_LINE = re.compile(r"^(.+?)\s+(en_[A-Z]{2})\s+#")
RATES = (135, 250)


def base_name(voice: str) -> str:
    return voice.split(" (")[0].strip()


def english_voices(listing: str) -> list[str]:
    voices = []
    for line in listing.splitlines():
        match = VOICE_LINE.match(line)
        if match:
            voices.append(match.group(1).strip())
    return voices


def split_voices(voices: Sequence[str]) -> tuple[list[str], list[str], list[str]]:
    excluded = sorted(v for v in voices if base_name(v) in NOVELTY)
    held = sorted(v for v in voices if base_name(v) in HELD_OUT_VOICES)
    train = sorted(v for v in voices if v not in excluded and v not in held)
    return train, held, excluded


def digest(items: Sequence[str]) -> str:
    return hashlib.sha256("\n".join(items).encode()).hexdigest()


def text_hash(text: str) -> str:
    return hashlib.sha256(normalise(text).encode()).hexdigest()[:16]


@dataclass(frozen=True)
class PoolSplit:
    train: list[str]
    test: list[str]
    dev: list[str]
    check: list[str]


def split_pool(pool: Sequence[str], seed: int, test: int, dev: int, check: int) -> PoolSplit:
    seen: set[str] = set()
    unique = []
    for sentence in pool:
        key = normalise(sentence)
        if key and key not in seen:
            seen.add(key)
            unique.append(sentence)
    order = list(range(len(unique)))
    random.Random(f"{seed}:pool").shuffle(order)
    shuffled = [unique[i] for i in order]
    held = test + dev + check
    if len(shuffled) <= held:
        raise ValueError("The sentence pool is too small for the held-out sets")
    return PoolSplit(train=shuffled[held:], test=shuffled[:test], dev=shuffled[test:test + dev],
                     check=shuffled[test + dev:held])


@lru_cache(maxsize=4)
def permutation(seed: int, epoch: int, size: int) -> tuple[int, ...]:
    order = list(range(size))
    random.Random(f"{seed}:epoch:{epoch}").shuffle(order)
    return tuple(order)


@dataclass(frozen=True)
class SyntheticSpec:
    index: int
    text: str
    voice: str
    rate: int
    augment_seed: int


def synthetic_spec(index: int, seed: int, sentences: Sequence[str], voices: Sequence[str],
                   group: int = 8) -> SyntheticSpec:
    epoch, position = divmod(index, len(sentences))
    text = sentences[permutation(seed, epoch, len(sentences))[position]]
    session = random.Random(f"{seed}:group:{index // group}")
    voice = session.choice(list(voices))
    rate = session.randint(*RATES)
    return SyntheticSpec(index, text, voice, rate, random.Random(f"{seed}:synthetic:{index}").getrandbits(31))


@dataclass(frozen=True)
class Recording:
    id: str
    speaker: str
    path: Path
    text: str


def librispeech(root: Path) -> list[Recording]:
    recordings = []
    for listing in sorted(root.glob("*/*/*.trans.txt")):
        for line in listing.read_text().splitlines():
            ident, _, text = line.strip().partition(" ")
            if ident and text:
                recordings.append(Recording(ident, ident.split("-")[0], listing.parent / f"{ident}.flac", text))
    return recordings


def split_speakers(recordings: Sequence[Recording], held: int, seed: int) -> tuple[list[Recording], list[Recording]]:
    speakers = sorted({r.speaker for r in recordings}, key=lambda s: (len(s), s))
    chosen = set(random.Random(f"{seed}:speakers").sample(speakers, held))
    return [r for r in recordings if r.speaker not in chosen], [r for r in recordings if r.speaker in chosen]


def real_order(recordings: Sequence[Recording], seed: int) -> list[Recording]:
    order = list(recordings)
    random.Random(f"{seed}:real").shuffle(order)
    return order


def real_augment_seed(index: int, seed: int) -> int:
    return random.Random(f"{seed}:real:{index}").getrandbits(31)


def batch_source(arm: str, batch: int, real_per_synthetic: int = 1) -> str:
    if arm in ("synthetic", "real"):
        return arm
    if arm == "mixed":
        return "real" if batch % (real_per_synthetic + 1) else "synthetic"
    raise ValueError(f"Unknown arm {arm}")
