"""Train MiniMac's ears on a resumable stream of synthetic and real speech; CPU only, audio is never kept on disk."""
from __future__ import annotations

import argparse
import json
import math
import random
import subprocess
import time
import wave
from collections import deque
from collections.abc import Callable, Sequence
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Protocol

import numpy as np
import torch
from torch.nn import functional as F

from src.speech.audio import RATE, apply_augment, decode, draw_augment, log_mel, synthesize_many
from src.speech.corpus import (Recording, batch_source, librispeech, real_augment_seed, real_order, split_speakers,
                               synthetic_spec)
from src.speech.ears import (Ears, EarsConfig, ctc_feasible, greedy, load_embedding, read_checkpoint, save_ears,
                              tensor_sha256)
from src.speech.text import spoken_ids
from src.speech.wer import corpus_errors

ROOT = Path(__file__).resolve().parents[1]
TOKENIZER = Path.home() / "Custom_ML_Agent/data/tokenizers/wikitext_8k_byte_level"
LANGUAGE_MODEL = ROOT / "checkpoints/general-next-token-07/model.pt"
EARS = ROOT / "checkpoints/ears-01"
LIBRISPEECH = Path.home() / "Custom_ML_Agent/data/external/librispeech"
IDENTITY = ("arm", "seed", "batch_seconds", "width", "layers", "augment", "real_augment", "lr", "warmup",
            "max_real_seconds", "group", "lookahead", "real_per_synthetic")
MILESTONES = (0.5, 1.0, 1.5, 2.0, 3.0, 4.0, 6.0, 8.0, 12.0, 16.0, 24.0, 32.0, 48.0)
HUMAN_VALIDATION_SPEAKERS = 6

Synthesizer = Callable[[list[str], str, int], list[np.ndarray]]


class Codec(Protocol):
    def encode(self, text: str, add_special_tokens: bool = False) -> list[int]: ...

    def decode(self, token_ids: list[int], skip_special_tokens: bool = True) -> str: ...


@dataclass(frozen=True)
class StreamConfig:
    arm: str = "mixed"
    seed: int = 2026
    batch_seconds: float = 120.0
    width: int = 256
    layers: int = 3
    workers: int = 4
    augment: float = 1.0
    real_augment: float = 0.5
    lr: float = 1.5e-3
    warmup: int = 200
    check_every: int = 50
    save_every: int = 25
    log_every: int = 5
    plan_seconds: float = 0.0
    max_real_seconds: float = 20.0
    group: int = 8
    lookahead: int = 2
    real_per_synthetic: int = 2


@dataclass(frozen=True)
class Item:
    source: str
    index: int
    text: str
    samples: np.ndarray | None
    error: str = ""


@dataclass(frozen=True)
class CheckItem:
    kind: str
    text: str
    samples: np.ndarray


def load_tokenizer(path: Path = TOKENIZER) -> Codec:
    from src.tokenization.bpe_tokenizer import BPETokenizer
    tokenizer: Codec = BPETokenizer.load(str(path))
    return tokenizer


def as_int(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise TypeError(f"Expected a number, found {type(value).__name__}")
    return int(value)


def as_float(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise TypeError(f"Expected a number, found {type(value).__name__}")
    return float(value)


def as_dict(value: object) -> dict[str, object]:
    if not isinstance(value, dict):
        raise TypeError(f"Expected a mapping, found {type(value).__name__}")
    return {str(k): v for k, v in value.items()}


def say(texts: list[str], voice: str, rate: int) -> list[np.ndarray]:
    return synthesize_many(texts, voice, rate, timeout=150.0)


class Prefetcher:
    def __init__(self, produce: Callable[[str, int], list[Item]], cursor: dict[str, int], sizes: dict[str, int],
                 workers: int, limits: dict[str, int]) -> None:
        self.produce = produce
        self.pool = ThreadPoolExecutor(max_workers=max(1, workers))
        self.next = {source: cursor[source] // sizes[source] for source in sizes}
        self.skip = {source: cursor[source] % sizes[source] for source in sizes}
        self.limits = limits
        self.depth = {"synthetic": 2 * workers + 2, "real": 3 * workers + 4}
        self.queues: dict[str, deque[Future[list[Item]]]] = {"synthetic": deque(), "real": deque()}
        self.ready: dict[str, deque[Item]] = {"synthetic": deque(), "real": deque()}

    def fill(self, source: str) -> None:
        queue = self.queues[source]
        while len(queue) < self.depth[source] and self.next[source] < self.limits[source]:
            queue.append(self.pool.submit(self.produce, source, self.next[source]))
            self.next[source] += 1

    def take(self, source: str) -> Item | None:
        self.fill(source)
        ready = self.ready[source]
        while not ready:
            queue = self.queues[source]
            if not queue:
                return None
            items = queue.popleft().result()
            ready.extend(items[self.skip[source]:])
            self.skip[source] = 0
            self.fill(source)
        return ready.popleft()

    def close(self) -> None:
        for queue in self.queues.values():
            for future in queue:
                future.cancel()
        self.pool.shutdown(wait=True, cancel_futures=True)


class Trainer:
    def __init__(self, config: StreamConfig, embedding: torch.Tensor, sentences: Sequence[str],
                 voices: Sequence[str], real: Sequence[Recording], folder: Path, *,
                 synthesizer: Synthesizer | None = None, check: Sequence[CheckItem] = (),
                 progress: Path | None = None, tokenizer: Codec | None = None,
                 meta: dict[str, object] | None = None) -> None:
        self.config = config
        self.sentences = list(sentences)
        self.voices = list(voices)
        self.real = list(real)
        self.folder = folder
        self.synthesizer = synthesizer if synthesizer is not None else say
        self.tokenizer = tokenizer if tokenizer is not None else load_tokenizer()
        self.check = [(c.kind, c.text, log_mel(torch.from_numpy(c.samples))) for c in check]
        self.progress = progress
        self.meta = meta or {}
        shape = EarsConfig(width=config.width, layers=config.layers, lookahead=config.lookahead)
        self.model = Ears(shape, embedding)
        self.optimizer = torch.optim.AdamW(self.model.parameters(), lr=config.lr, weight_decay=0.01)
        self.step = 0
        self.cursor = {"synthetic": 0, "real": 0}
        self.totals: dict[str, float] = {"synthetic_utterances": 0, "real_utterances": 0, "synthetic_seconds": 0.0,
                                         "real_seconds": 0.0, "infeasible": 0, "failed": 0, "too_long": 0,
                                         "nonfinite": 0}
        self.timing = {"gather": 0.0, "train": 0.0, "check": 0.0}
        self.wall = 0.0
        self.consumed: list[tuple[str, int]] = []
        self.last_loss = math.nan
        folder.mkdir(parents=True, exist_ok=True)
        if self.path.exists():
            self.restore()

    @property
    def path(self) -> Path:
        return self.folder / "ears.pt"

    def position(self) -> dict[str, int]:
        return {"step": self.step, **self.cursor}

    def seen_seconds(self) -> float:
        return self.totals["synthetic_seconds"] + self.totals["real_seconds"]

    def identity(self) -> dict[str, object]:
        settings = asdict(self.config)
        return {key: settings[key] for key in IDENTITY}

    def restore(self) -> None:
        saved = read_checkpoint(self.path)
        stream = as_dict(saved.get("stream"))
        if as_dict(stream.get("identity")) != self.identity():
            raise ValueError(f"{self.path} was trained with different settings: {stream.get('identity')}")
        if saved.get("embedding_sha256") != tensor_sha256(self.model.embedding):
            raise ValueError("The saved ears used a different language model embedding matrix")
        self.model.load_state_dict(as_dict(saved.get("state")), strict=True)
        self.optimizer.load_state_dict(as_dict(saved.get("optimizer")))
        self.step = as_int(stream.get("step"))
        cursor = as_dict(stream.get("cursor"))
        self.cursor = {"synthetic": as_int(cursor.get("synthetic")), "real": as_int(cursor.get("real"))}
        totals = as_dict(stream.get("totals"))
        self.totals = {key: as_float(totals.get(key, 0.0)) for key in self.totals}
        self.wall = as_float(stream.get("wall_seconds", 0.0))

    def milestone(self, before: float) -> None:
        for hours in MILESTONES:
            if before < hours * 3600 <= self.seen_seconds():
                stream = {"identity": self.identity(), "config": asdict(self.config), "step": self.step,
                          "cursor": dict(self.cursor), "totals": dict(self.totals), "wall_seconds": self.wall}
                save_ears(self.folder / f"ears-{hours:g}h.pt", self.model, {"stream": stream, "meta": self.meta})

    def save(self) -> None:
        stream = {"identity": self.identity(), "config": asdict(self.config), "step": self.step,
                  "cursor": dict(self.cursor), "totals": dict(self.totals), "wall_seconds": self.wall}
        save_ears(self.path, self.model, {"optimizer": self.optimizer.state_dict(), "stream": stream,
                                          "meta": self.meta})

    def produce(self, source: str, unit: int) -> list[Item]:
        if source == "synthetic":
            size = self.config.group
            specs = [synthetic_spec(i, self.config.seed, self.sentences, self.voices, size)
                     for i in range(unit * size, (unit + 1) * size)]
            try:
                audio = self.synthesizer([spec.text for spec in specs], specs[0].voice, specs[0].rate)
            except (subprocess.SubprocessError, OSError, ValueError, EOFError, wave.Error) as error:
                return [Item(source, spec.index, spec.text, None, f"failed: {type(error).__name__}") for spec in specs]
            items = []
            for spec, samples in zip(specs, audio):
                augment = draw_augment(random.Random(spec.augment_seed), self.config.augment)
                items.append(Item(source, spec.index, spec.text, apply_augment(samples, augment, spec.augment_seed)))
            return items
        recording = self.real[unit]
        try:
            heard = decode(recording.path)
        except (subprocess.SubprocessError, OSError) as error:
            return [Item(source, unit, recording.text, None, f"failed: {type(error).__name__}")]
        if len(heard) > self.config.max_real_seconds * RATE:
            return [Item(source, unit, recording.text, None, "too_long")]
        seed = real_augment_seed(unit, self.config.seed)
        augment = draw_augment(random.Random(seed), self.config.real_augment)
        return [Item(source, unit, recording.text, apply_augment(heard, augment, seed))]

    def gather(self, prefetcher: Prefetcher, source: str) -> list[tuple[Item, torch.Tensor, list[int]]]:
        batch: list[tuple[Item, torch.Tensor, list[int]]] = []
        seconds = 0.0
        while seconds < self.config.batch_seconds:
            item = prefetcher.take(source)
            if item is None:
                break
            self.cursor[source] = item.index + 1
            self.consumed.append((source, item.index))
            if item.samples is None:
                self.totals["too_long" if item.error == "too_long" else "failed"] += 1
                continue
            features = log_mel(torch.from_numpy(item.samples))
            target = spoken_ids(self.tokenizer, item.text)
            if not target or not ctc_feasible(target, len(features) // self.model.config.stack):
                self.totals["infeasible"] += 1
                continue
            batch.append((item, features, target))
            seconds += len(item.samples) / RATE
        return batch

    def learning_rate(self) -> float:
        warm = min(1.0, (self.step + 1) / max(1, self.config.warmup))
        if self.config.plan_seconds <= 0:
            return self.config.lr * warm
        progress = self.seen_seconds() / self.config.plan_seconds
        decay = 1.0 if progress < 0.7 else 0.1 + 0.45 * (1 + math.cos(math.pi * min(1.0, (progress - 0.7) / 0.3)))
        return self.config.lr * warm * decay

    def train_step(self, batch: list[tuple[Item, torch.Tensor, list[int]]]) -> float:
        features = torch.nn.utils.rnn.pad_sequence([f for _, f, _ in batch], batch_first=True)
        lengths = torch.tensor([len(f) for _, f, _ in batch])
        targets = torch.tensor([t for _, _, target in batch for t in target])
        target_lengths = torch.tensor([len(target) for _, _, target in batch])
        self.model.train()
        log_probs, _ = self.model(features, lengths=lengths)
        loss = F.ctc_loss(log_probs.transpose(0, 1), targets, self.model.output_lengths(lengths), target_lengths,
                          blank=self.model.blank_id, reduction="sum") / target_lengths.sum()
        for group in self.optimizer.param_groups:
            group["lr"] = self.learning_rate()
        self.optimizer.zero_grad(set_to_none=True)
        if not torch.isfinite(loss):
            self.totals["nonfinite"] += 1
            self.step += 1
            return math.nan
        loss.backward()
        norm = torch.nn.utils.clip_grad_norm_(self.model.parameters(), 5.0)
        if not torch.isfinite(norm):
            self.optimizer.zero_grad(set_to_none=True)
            self.totals["nonfinite"] += 1
            self.step += 1
            return math.nan
        self.optimizer.step()
        self.step += 1
        for item, _, _ in batch:
            self.totals[f"{item.source}_utterances"] += 1
            if item.samples is not None:
                self.totals[f"{item.source}_seconds"] += len(item.samples) / RATE
        return float(loss.item())

    @torch.no_grad()
    def evaluate_check(self) -> dict[str, dict[str, object]]:
        self.model.eval()
        results: dict[str, list[tuple[str, str]]] = {}
        for kind, text, features in self.check:
            log_probs, _ = self.model(features.unsqueeze(0))
            hypothesis = self.tokenizer.decode(greedy(log_probs[0], self.model.blank_id))
            results.setdefault(kind, []).append((text, hypothesis))
        report: dict[str, dict[str, object]] = {}
        for kind, pairs in results.items():
            errors = corpus_errors(pairs)
            report[kind] = {"wer": errors.rate, "words": errors.words, "example": list(pairs[0])}
        return report

    def record(self, values: dict[str, object]) -> None:
        if self.progress is None:
            return
        with self.progress.open("a") as out:
            out.write(json.dumps(values) + "\n")
            out.flush()

    def snapshot(self, losses: list[float]) -> dict[str, object]:
        return {"step": self.step, "utterances": int(self.totals["synthetic_utterances"] + self.totals["real_utterances"]),
                "audio_seconds": round(self.seen_seconds(), 1), **{k: round(v, 1) for k, v in self.totals.items()},
                "loss": round(sum(losses) / len(losses), 4) if losses else None, "lr": self.learning_rate(),
                "wall_seconds": round(self.wall, 1), "cursor": dict(self.cursor),
                "timing": {k: round(v, 1) for k, v in self.timing.items()}}

    def run(self, max_batches: int | None = None, max_seconds: float | None = None,
            max_audio_seconds: float | None = None) -> None:
        limits = {"synthetic": 1 << 62, "real": len(self.real)}
        sizes = {"synthetic": self.config.group, "real": 1}
        prefetcher = Prefetcher(self.produce, self.cursor, sizes, self.config.workers, limits)
        started = time.monotonic()
        base = self.wall
        done = 0
        losses: list[float] = []
        try:
            while max_batches is None or done < max_batches:
                if max_seconds is not None and time.monotonic() - started >= max_seconds:
                    break
                if max_audio_seconds is not None and self.seen_seconds() >= max_audio_seconds:
                    break
                source = batch_source(self.config.arm, self.step, self.config.real_per_synthetic)
                before = self.seen_seconds()
                clock = time.monotonic()
                batch = self.gather(prefetcher, source)
                self.timing["gather"] += time.monotonic() - clock
                if not batch:
                    break
                clock = time.monotonic()
                loss = self.train_step(batch)
                self.timing["train"] += time.monotonic() - clock
                if math.isfinite(loss):
                    self.last_loss = loss
                    losses.append(loss)
                self.milestone(before)
                done += 1
                self.wall = base + time.monotonic() - started
                checking = self.config.check_every > 0 and self.check and self.step % self.config.check_every == 0
                if checking or (self.config.log_every > 0 and self.step % self.config.log_every == 0):
                    values = self.snapshot(losses)
                    if checking:
                        clock = time.monotonic()
                        values["check"] = self.evaluate_check()
                        self.timing["check"] += time.monotonic() - clock
                    self.record(values)
                    print(json.dumps(values), flush=True)
                    losses = []
                if self.config.save_every > 0 and self.step % self.config.save_every == 0:
                    self.save()
        finally:
            prefetcher.close()
            self.wall = base + time.monotonic() - started


def read_manifest(path: Path) -> dict[str, object]:
    loaded = json.loads(path.read_text())
    return as_dict(loaded)


def string_list(value: object) -> list[str]:
    if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
        raise TypeError("Expected a list of strings")
    return [str(v) for v in value]


def held_out_texts(manifest: dict[str, object], key: str) -> list[str]:
    entries = as_dict(manifest["sentences"])[key]
    if not isinstance(entries, list):
        raise TypeError(f"Expected a list of {key} sentences")
    return [str(as_dict(entry)["text"]) for entry in entries]


def real_ready(root: Path = LIBRISPEECH) -> Path | None:
    folder = root / "LibriSpeech/train-clean-100"
    if (root / "train-clean-100.tar.gz").exists() or not folder.is_dir():
        return None
    return folder


def real_split(folder: Path, seed: int) -> tuple[list[Recording], list[Recording]]:
    train, validation = split_speakers(librispeech(folder), HUMAN_VALIDATION_SPEAKERS, seed)
    return real_order(train, seed), sorted(validation, key=lambda r: r.id)


def speak_group(texts: list[str], voice: str, rate: int) -> list[np.ndarray | None]:
    try:
        return list(synthesize_many(texts, voice, rate, timeout=240.0))
    except (subprocess.SubprocessError, OSError, ValueError, EOFError, wave.Error):
        pieces: list[np.ndarray | None] = []
        for text in texts:
            try:
                pieces.append(synthesize_many([text], voice, rate, timeout=120.0)[0])
            except (subprocess.SubprocessError, OSError, ValueError, EOFError, wave.Error):
                pieces.append(None)
        return pieces


def check_items(manifest: dict[str, object], voices: list[str], validation: list[Recording], workers: int,
                count: int = 24) -> list[CheckItem]:
    sentences = held_out_texts(manifest, "check")
    groups = [(sentences[i:i + 4], voices[(i // 4 * 7) % len(voices)]) for i in range(0, len(sentences), 4)]
    rng = random.Random("check:human")
    people = rng.sample(validation, min(count, len(validation))) if validation else []
    with ThreadPoolExecutor(max_workers=workers) as pool:
        spoken = list(pool.map(lambda job: speak_group(job[0], job[1], 180), groups))
        heard = list(pool.map(lambda r: decode(r.path), people))
    items = [CheckItem("synthetic", text, samples)
             for (texts, _), audio in zip(groups, spoken) for text, samples in zip(texts, audio) if samples is not None]
    return items + [CheckItem("human_validation", r.text, samples) for r, samples in zip(people, heard)]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--arm", choices=("synthetic", "real", "mixed"), required=True)
    parser.add_argument("--folder", type=Path)
    parser.add_argument("--manifest", type=Path, default=EARS / "manifest.json")
    parser.add_argument("--language-model", type=Path, default=LANGUAGE_MODEL)
    parser.add_argument("--minutes", type=float, help="Wall-clock limit for this invocation")
    parser.add_argument("--audio-hours", type=float, help="Stop once this much audio has been trained in total")
    parser.add_argument("--plan-hours", type=float, default=0.0, help="Audio hours over which the rate decays")
    parser.add_argument("--max-batches", type=int)
    parser.add_argument("--width", type=int, default=256)
    parser.add_argument("--layers", type=int, default=3)
    parser.add_argument("--lookahead", type=int, default=2)
    parser.add_argument("--real-per-synthetic", type=int, default=2)
    parser.add_argument("--warmup", type=int, default=100)
    parser.add_argument("--max-real-seconds", type=float, default=16.5)
    parser.add_argument("--batch-seconds", type=float, default=60.0)
    parser.add_argument("--lr", type=float, default=1.5e-3)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--check-every", type=int, default=40)
    parser.add_argument("--save-every", type=int, default=20)
    args = parser.parse_args()
    if not 1 <= args.threads <= 4 or not 1 <= args.workers <= 4:
        parser.error("Use at most 4 torch threads and at most 4 synthesis or decoding workers")
    torch.set_num_threads(args.threads)
    manifest = read_manifest(args.manifest)
    voices = as_dict(manifest["voices"])
    train_voices = string_list(voices["train"])
    sentences_file = ROOT / str(as_dict(manifest["sentences"])["train_file"])
    sentences = sentences_file.read_text().splitlines()
    folder = real_ready()
    real: list[Recording] = []
    validation: list[Recording] = []
    if folder is not None:
        real, validation = real_split(folder, int(str(manifest["seed"])))
    if args.arm != "synthetic" and not real:
        parser.error("Real speech is not ready: train-clean-100 is missing or still being extracted")
    config = StreamConfig(arm=args.arm, seed=int(str(manifest["seed"])), batch_seconds=args.batch_seconds,
                          width=args.width, layers=args.layers, lookahead=args.lookahead, workers=args.workers,
                          lr=args.lr, warmup=args.warmup, real_per_synthetic=args.real_per_synthetic,
                          max_real_seconds=args.max_real_seconds,
                          check_every=args.check_every, save_every=args.save_every,
                          plan_seconds=args.plan_hours * 3600)
    destination = args.folder or EARS / args.arm
    embedding = load_embedding(args.language_model)
    check = check_items(manifest, train_voices, validation, args.workers)
    meta: dict[str, object] = {"manifest": str(args.manifest), "language_model": str(args.language_model),
                               "real_train_recordings": len(real),
                               "human_validation_speakers": sorted({r.speaker for r in validation})}
    trainer = Trainer(config, embedding, sentences, train_voices, real, destination, check=check,
                      progress=destination / "progress.jsonl", meta=meta)
    print(json.dumps({"start": trainer.position(), "parameters": trainer.model.parameter_count(),
                      "real_recordings": len(real), "check_items": len(check)}), flush=True)
    try:
        trainer.run(max_batches=args.max_batches, max_seconds=args.minutes * 60 if args.minutes else None,
                    max_audio_seconds=args.audio_hours * 3600 if args.audio_hours else None)
    finally:
        trainer.save()
        values = trainer.snapshot([trainer.last_loss] if math.isfinite(trainer.last_loss) else [])
        values["check"] = trainer.evaluate_check()
        values["final"] = True
        trainer.record(values)
        print(json.dumps(values), flush=True)


if __name__ == "__main__":
    main()
