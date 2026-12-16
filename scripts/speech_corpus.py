"""Build the speech sentence pool, held-out sentences and voices, and record them in a manifest with hashes."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
from collections import Counter
from collections.abc import Iterator
from pathlib import Path

from src.speech.corpus import digest, english_voices, split_pool, split_voices, text_hash
from src.speech.ears import load_embedding, tensor_sha256
from src.speech.text import ProtectedGuard, normalise, split_sentences, untokenize, usable

ROOT = Path(__file__).resolve().parents[1]
DATA = Path.home() / "Custom_ML_Agent/data"
SEED = 2026
TAG = re.compile(r"^\s*\[\s*\w+\s*\]\s*")
SOURCES = {
    "wikitext": (DATA / "training/general/wikitext.txt", (0.02, 0.84), 24, 160_000, True),
    "fineweb-edu": (DATA / "training/general/fineweb-edu.txt", (0.02, 0.84), 24, 160_000, False),
    "dialogue": (ROOT / "data/refinement-v1/dialogue.txt", (0.0, 0.88), 24, 200_000, False),
    "writingprompts": (DATA / "training/creative/writingprompts.txt", (0.0, 0.9), 16, 160_000, True),
    "bookcorpus": (DATA / "training/creative/bookcorpus.txt", (0.0, 1.0), 1, 3_000_000, True),
}


def read_range(path: Path, start: int, size: int) -> tuple[list[str], bytes]:
    lines: list[str] = []
    raw = bytearray()
    with path.open("rb") as source:
        source.seek(start)
        if start:
            source.readline()
        while source.tell() < start + size:
            line = source.readline()
            if not line:
                break
            raw.extend(line)
            try:
                lines.append(line.decode("utf-8"))
            except UnicodeDecodeError:
                continue
    return lines, bytes(raw)


def ranges(path: Path, span: tuple[float, float], parts: int, size: int) -> list[tuple[int, int]]:
    total = path.stat().st_size
    low, high = int(total * span[0]), int(total * span[1])
    step = (high - low) // parts
    return [(low + i * step, min(low + i * step + size, high)) for i in range(parts)]


def candidates(line: str, wikitext_style: bool) -> Iterator[str]:
    text = line.replace("<newline>", " ").strip()
    if not text or text.startswith("="):
        return
    text = TAG.sub("", text)
    if wikitext_style:
        text = untokenize(text)
    yield from split_sentences(text)


def protected_texts() -> Iterator[str]:
    manifest = json.loads((ROOT / "data/stream-08/manifest.json").read_text())
    for name in ("wikitext.txt", "fineweb-edu.txt"):
        path = DATA / "training/general" / name
        total = path.stat().st_size
        starts = [(total * 85 // 100, 200_000), (total * 9 // 10, 200_000)]
        starts += [(total * pct // 100, 100_000) for pct in range(91, 99)]
        for start, size in starts:
            yield from read_range(path, start, size)[0]
    wide = manifest["validation_wide"]
    for name, path in (("wikitext.txt", DATA / "training/general/wikitext.txt"),
                       ("fineweb-edu.txt", DATA / "training/general/fineweb-edu.txt"),
                       ("dialogue.txt", ROOT / "data/refinement-v1/dialogue.txt")):
        for start, stop in wide[name]["spans"]:
            yield from read_range(path, start, stop - start + 4096)[0]
    for number in manifest["reserved_books"]:
        yield (DATA / "external/gutenberg" / f"gutenberg_{number}.txt").read_text(encoding="utf-8-sig")


def gather(guard: ProtectedGuard) -> tuple[dict[str, list[str]], dict[str, object]]:
    pools: dict[str, list[str]] = {}
    audit: dict[str, object] = {}
    for name, (path, span, parts, size, wikitext_style) in SOURCES.items():
        kept: list[str] = []
        reasons: Counter[str] = Counter()
        spans = ranges(path, span, parts, size)
        reader = hashlib.sha256()
        for start, stop in spans:
            lines, raw = read_range(path, start, stop - start)
            reader.update(raw)
            for line in lines:
                for sentence in candidates(line, wikitext_style):
                    if not usable(sentence):
                        reasons["unusable"] += 1
                    elif guard.blocks(sentence):
                        reasons["protected_overlap"] += 1
                    else:
                        kept.append(sentence)
        pools[name] = kept
        audit[name] = {"path": str(path), "size": path.stat().st_size, "byte_ranges": spans,
                       "read_sha256": reader.hexdigest(), "kept": len(kept), "rejected": dict(reasons)}
        print(name, len(kept), dict(reasons), flush=True)
    return pools, audit


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "checkpoints/ears-01")
    parser.add_argument("--language-model", type=Path, default=ROOT / "checkpoints/general-next-token-07/model.pt")
    parser.add_argument("--tokenizer", type=Path, default=DATA / "tokenizers/wikitext_8k_byte_level")
    parser.add_argument("--test", type=int, default=300)
    parser.add_argument("--dev", type=int, default=120)
    parser.add_argument("--check", type=int, default=32)
    args = parser.parse_args()
    manifest_path = args.output / "manifest.json"
    if manifest_path.exists():
        parser.error(f"{manifest_path} exists; the held-out split is fixed once written")
    args.output.mkdir(parents=True, exist_ok=True)
    guard = ProtectedGuard(untokenize(text) for text in protected_texts())
    print("protected spans", len(guard.spans), flush=True)
    pools, audit = gather(guard)
    pool = [sentence for name in SOURCES for sentence in pools[name]]
    split = split_pool(pool, SEED, args.test, args.dev, args.check)
    held_guard = ProtectedGuard(split.test + split.dev + split.check)
    train = [sentence for sentence in split.train if not held_guard.blocks(sentence)]
    train_file = args.output / "sentences-train.txt"
    train_file.write_text("\n".join(train) + "\n")
    origin = {normalise(s): name for name in SOURCES for s in pools[name]}
    listing = subprocess.run(["/usr/bin/say", "-v", "?"], capture_output=True, text=True, check=True).stdout
    train_voices, held_voices, excluded = split_voices(english_voices(listing))

    def described(sentences: list[str]) -> list[dict[str, str]]:
        return [{"text": s, "spoken": normalise(s), "sha256_16": text_hash(s), "source": origin[normalise(s)]}
                for s in sentences]

    manifest = {
        "format": 1, "seed": SEED,
        "target_form": ("lower-case words; apostrophes kept inside words; all other punctuation, digits and "
                        "symbols removed; encoded as ' ' + text with the unchanged 8k byte-level BPE tokenizer"),
        "language_model": {"path": str(args.language_model),
                           "embedding_sha256": tensor_sha256(load_embedding(args.language_model))},
        "tokenizer": {"path": str(args.tokenizer),
                      **{name: hashlib.sha256((args.tokenizer / name).read_bytes()).hexdigest()
                         for name in ("config.json", "vocab.json", "merges.json")}},
        "protected_guard": {"rule": "reject any sentence sharing an 8-word span (or its whole text if shorter) with "
                                    "protected or validation text of the language model",
                            "inputs": "general corpora 85-100% samples, validation_wide spans, reserved books "
                                      "11, 16, 36, 120",
                            "spans": len(guard.spans)},
        "sources": audit,
        "sentences": {"train_file": str(train_file.relative_to(ROOT)), "train_count": len(train),
                      "train_near_duplicates_of_held_out_removed": len(split.train) - len(train),
                      "train_sha256": hashlib.sha256(train_file.read_bytes()).hexdigest(),
                      "test": described(split.test), "dev": described(split.dev), "check": described(split.check),
                      "test_sha256": digest(split.test), "dev_sha256": digest(split.dev),
                      "check_sha256": digest(split.check)},
        "voices": {"train": train_voices, "held_out": held_voices, "excluded_novelty": excluded,
                   "train_sha256": digest(train_voices), "held_out_sha256": digest(held_voices),
                   "say_listing_sha256": hashlib.sha256(listing.encode()).hexdigest()},
    }
    manifest_path.write_text(json.dumps(manifest, indent=1) + "\n")
    print(json.dumps({"train": len(train), "test": len(split.test), "dev": len(split.dev),
                      "check": len(split.check), "voices": {"train": len(train_voices), "held_out": held_voices}}))


if __name__ == "__main__":
    main()
