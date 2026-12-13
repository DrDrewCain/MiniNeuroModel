from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from pathlib import Path

import torch

from scripts.fit_recall import corpora, samples
from scripts.inventory_sources import EXTERNAL_TEST, LONG, Encoder, history, overlaps
from scripts.prepare_prose import BOOKS as PROSE_BOOKS
from scripts.prepare_prose import clean, paragraphs
from scripts.prepare_stream import BOOKS, LENGTH, UNSEEN, prose_test
from scripts.refine_local import BPETokenizer, exclude_overlaps, protected_windows, sha256
from scripts.text_quality import validate_text

DESCRIPTION = "Build a large stream of never-sampled local text with a wider held-out validation set."
SEED = 808
RESERVE = 16
WORDS = 13
ROW = LENGTH + 1
PART_ROWS = 512
WIDE = "validation_wide"
FRESH = (10, 12, 41, 74, 76, 100, 147, 345, 394, 408, 409, 779, 815, 829, 844, 851, 1080, 1251, 1513, 1600, 1952,
         1998, 2160, 2274, 2542, 3207, 3296, 3300, 3600, 4085, 4300, 4351, 4363, 5197, 5200, 6130, 6593, 6761, 7142,
         7241, 7370, 8438, 8800, 12345, 16328, 26184, 27827, 28054, 34901, 36034, 41445, 60976, 67979, 72679)
RESERVED = (*UNSEEN, EXTERNAL_TEST)


@dataclass(frozen=True)
class Source:
    name: str
    path: Path
    train: tuple[int, int]
    holdout: tuple[int, int]
    holdout_rows: int


@dataclass(frozen=True)
class Reading:
    rows: torch.Tensor
    end: int
    damaged: int
    repeated: int


@dataclass(frozen=True)
class Guard:
    windows: set[bytes]
    shingles: set[str]
    table: list[bytes]


def catalogue(root: Path, workspace: Path, books: Path) -> list[Source]:
    general = [Source(path.name, path, (42, 63), (86, 90), 128) for path in corpora(root)[0]]
    return general + [Source("arxiv.txt", root / "training/science/arxiv.txt", (0, 90), (90, 100), 64),
                      Source("pubmed.txt", root / "training/science/pubmed.txt", (0, 90), (90, 100), 64),
                      Source("fresh-books.txt", books, (0, 90), (90, 100), 64),
                      Source("dialogue.txt", workspace / "data/refinement-v1/dialogue.txt", (40, 90), (90, 100), 64)]


def readable(raw: bytes, path: Path) -> str | None:
    try:
        text = raw.decode("utf-8")
        validate_text(text, path)
    except ValueError:
        return None
    return text.strip()


def repeated_line(text: str, lines: set[bytes] | None) -> bool:
    if lines is None or len(text) < LONG:
        return False
    digest = hashlib.blake2b(text.encode(), digest_size=8).digest()
    if digest in lines:
        return True
    lines.add(digest)
    return False


def read_rows(path: Path, tokenizer: Encoder, start: int, stop: int, rows: int, lines: set[bytes] | None,
              partial: bool = False) -> Reading:
    ids: list[int] = []
    required = rows * ROW
    damaged = repeated = 0
    with path.open("rb") as source:
        source.seek(start)
        if start:
            source.readline()
        while source.tell() < stop and len(ids) < required:
            raw = source.readline()
            if not raw or source.tell() > stop:
                break
            text = readable(raw, path)
            if text is None:
                damaged += 1
                continue
            if repeated_line(text, lines):
                repeated += 1
                continue
            if text:
                ids.extend(tokenizer.encode(text, add_special_tokens=True))
        end = source.tell()
    if len(ids) < required and not partial:
        raise ValueError(f"Insufficient text in {path.name} between bytes {start} and {stop}")
    complete = min(rows, len(ids) // ROW)
    return Reading(torch.tensor(ids[:complete * ROW], dtype=torch.int32).reshape(complete, ROW), end, damaged, repeated)


def bounds(size: int, percent: tuple[int, int], parts: int) -> list[tuple[int, int]]:
    low, high = size * percent[0] // 100, size * percent[1] // 100
    return [(low + (high - low) * i // parts, low + (high - low) * (i + 1) // parts) for i in range(parts)]


def token_bytes(tokenizer: BPETokenizer) -> list[bytes]:
    table = [b" "] * len(tokenizer)
    for index, token in tokenizer.inverse_vocab.items():
        if token not in tokenizer.special_tokens:
            table[index] = bytes(tokenizer.byte_decoder[char] for char in token)
    return table


def words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", text.lower())


def shingles(tokens: list[str], width: int = WORDS) -> Iterator[str]:
    return (" ".join(tokens[i:i + width]) for i in range(len(tokens) - width + 1))


def row_words(row: torch.Tensor, table: list[bytes]) -> list[str]:
    return words(b"".join(table[index] for index in row.tolist()).decode("utf-8", errors="replace"))


def drop_shared_words(rows: torch.Tensor, guard: Guard) -> tuple[torch.Tensor, int]:
    keep = [i for i, row in enumerate(rows)
            if not any(key in guard.shingles for key in shingles(row_words(row, guard.table)))]
    return rows[keep], len(rows) - len(keep)


def screen(rows: torch.Tensor, guard: Guard, seen: set[bytes]) -> tuple[torch.Tensor, dict[str, int]]:
    kept, audit = exclude_overlaps(rows, guard.windows, seen)
    if not guard.shingles:
        return kept, {**audit, "shared_word_spans": 0}
    kept, shared = drop_shared_words(kept, guard)
    return kept, {**audit, "shared_word_spans": shared}


def collect(source: Source, tokenizer: Encoder, count: int, guard: Guard, seen: set[bytes],
            generator: torch.Generator, reserve: int = RESERVE,
            part_rows: int = PART_ROWS) -> tuple[torch.Tensor, dict[str, object]]:
    parts = max(1, math.ceil(count / part_rows))
    per_part = math.ceil((count + count // reserve) / parts)
    lines: set[bytes] = set()
    kept: list[torch.Tensor] = []
    spans: list[tuple[int, int]] = []
    totals = dict.fromkeys(("candidates", "duplicates", "overlaps", "shared_word_spans", "damaged_lines",
                            "repeated_lines", "short_parts"), 0)
    deficit = 0
    for start, stop in bounds(source.path.stat().st_size, source.train, parts):
        reading = read_rows(source.path, tokenizer, start, stop, per_part + deficit, lines, partial=True)
        deficit += per_part - len(reading.rows)
        rows, audit = screen(reading.rows, guard, seen)
        kept.append(rows)
        spans.append((start, reading.end))
        for key, value in {**audit, "damaged_lines": reading.damaged, "repeated_lines": reading.repeated,
                           "short_parts": int(deficit > 0)}.items():
            totals[key] += value
    pool = torch.cat(kept)
    if len(pool) < count:
        raise ValueError(f"Too few new rows in {source.name}: {len(pool)} of {count}")
    chosen = pool[torch.randperm(len(pool), generator=generator)[:count]]
    return chosen, {**totals, "rows": count, "train_percent": source.train, "spans": spans}


def holdout(source: Source, tokenizer: Encoder) -> tuple[torch.Tensor, list[tuple[int, int]]]:
    parts = source.holdout_rows // 16
    readings = [read_rows(source.path, tokenizer, start, stop, 16, None)
                for start, stop in bounds(source.path.stat().st_size, source.holdout, parts)]
    spans = [(start, reading.end) for (start, _), reading in
             zip(bounds(source.path.stat().st_size, source.holdout, parts), readings)]
    return torch.cat([reading.rows for reading in readings]), spans


def allocate(mix: dict[str, float], total: int) -> dict[str, int]:
    weight = sum(mix.values())
    exact = {name: total * share / weight for name, share in mix.items()}
    counts = {name: math.floor(value) for name, value in exact.items()}
    for name in sorted(exact, key=lambda key: counts[key] - exact[key])[:total - sum(counts.values())]:
        counts[name] += 1
    return counts


def parse_mix(text: str) -> dict[str, float]:
    mix = {}
    for item in text.split(","):
        name, _, share = item.partition("=")
        mix[name.strip()] = float(share)
    if not mix or min(mix.values()) <= 0:
        raise ValueError("Give positive shares as name=share pairs")
    return mix


def pack_fresh_books(root: Path, destination: Path) -> None:
    sources = [root / "external/gutenberg" / f"gutenberg_{i}.txt" for i in FRESH]
    with destination.open("x", encoding="utf-8") as out:
        for paragraph in clean(text for source in sources for text in paragraphs(source)):
            out.write(paragraph + "\n")


def prior_rows(streams: list[Path]) -> tuple[set[bytes], dict[str, str]]:
    seen: set[bytes] = set()
    hashes = {}
    for folder in streams:
        path = folder / "batches.pt"
        digest = sha256(path)
        if json.loads((folder / "manifest.json").read_text())["sha256"] != digest:
            raise ValueError(f"{folder} does not match its manifest")
        stream = torch.load(path, weights_only=True, map_location="cpu")["stream"]
        seen.update(row.tobytes() for row in stream.int().reshape(-1, ROW).numpy())
        hashes[str(folder)] = digest
    return seen, hashes


def reference_validation(groups: dict[str, dict[str, torch.Tensor]], folder: Path) -> dict[str, torch.Tensor]:
    data = torch.load(folder / "batches.pt", weights_only=True, map_location="cpu")
    stored: dict[str, torch.Tensor] = data["validation"]
    fresh = groups["validation"]
    if stored.keys() != fresh.keys() or not all(torch.equal(stored[k].long(), fresh[k].long()) for k in stored):
        raise ValueError(f"Validation rows differ from {folder}")
    return stored


def protected_text(root: Path, rows: Iterable[torch.Tensor], table: list[bytes]) -> set[str]:
    keys = {key for matrix in rows for row in matrix for key in shingles(row_words(row, table))}
    for number in RESERVED:
        text = (root / "external/gutenberg" / f"gutenberg_{number}.txt").read_text(encoding="utf-8-sig")
        keys.update(shingles(words(text)))
    return keys


def disjoint(source: Source, tokenizer: BPETokenizer, train: list[tuple[int, int]],
             held: list[tuple[int, int]]) -> dict[str, int]:
    reads, blocked, limit = history(source.path, tokenizer, source.name)
    crossing = [span for span in train + held if overlaps(span, blocked)] + [span for span in train if span[1] > limit]
    if crossing:
        raise ValueError(f"{source.name} reuses bytes read earlier or passes its training limit: {crossing[:3]}")
    return {"earlier_reads": len(reads), "blocked_spans": len(blocked), "crossing_spans": 0}


def main() -> None:
    parser = argparse.ArgumentParser(description=DESCRIPTION)
    parser.add_argument("--data-root", type=Path, required=True)
    parser.add_argument("--workspace", type=Path, default=Path("."))
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--steps", type=int, required=True)
    parser.add_argument("--mix", type=parse_mix, required=True, help="Shares such as wikitext.txt=3,arxiv.txt=1")
    parser.add_argument("--prior", type=Path, nargs="+", required=True)
    parser.add_argument("--reference", type=Path, required=True, help="Stream whose validation rows are kept")
    args = parser.parse_args()
    if args.steps < 1 or (args.output / "batches.pt").exists() or (args.output / "manifest.json").exists():
        parser.error("Use a positive step count and an output without a stream")
    root = args.data_root
    tok = BPETokenizer.load(str(root / "tokenizers/wikitext_8k_byte_level"))
    torch.set_num_threads(2)
    generator = torch.Generator().manual_seed(SEED)
    args.output.mkdir(parents=True, exist_ok=True)
    books = args.output / "fresh-books.txt"
    pack_fresh_books(root, books)
    known = {source.name: source for source in catalogue(root, args.workspace, books)}
    if set(args.mix) - set(known):
        parser.error(f"Unknown sources; choose from {sorted(known)}")
    groups = samples(root, tok)
    groups["new_prose"] = prose_test(root, tok)
    validation = reference_validation(groups, args.reference)
    wide, wide_spans = {}, {}
    for source in known.values():
        wide[source.name], wide_spans[source.name] = holdout(source, tok)
    table = token_bytes(tok)
    protected_rows = [rows for group in groups.values() for rows in group.values()] + list(wide.values())
    guard = Guard(protected_windows(protected_rows), protected_text(root, protected_rows, table), table)
    seen, prior = prior_rows(args.prior)
    counts = allocate(args.mix, args.steps * 8)
    chosen, audit = [], {}
    for name, count in counts.items():
        rows, report = collect(known[name], tok, count, guard, seen, generator)
        spans = report["spans"]
        if not isinstance(spans, list):
            raise TypeError("Expected recorded spans")
        audit[name] = {**report, **disjoint(known[name], tok, spans, wide_spans[name]),
                       "sha256": sha256(known[name].path)}
        chosen.append(rows)
        print(name, count, {k: v for k, v in report.items() if k != "spans"}, flush=True)
    pool = torch.cat(chosen)
    stream = pool[torch.randperm(len(pool), generator=generator)].reshape(args.steps, 8, ROW).contiguous()
    destination = args.output / "batches.pt"
    torch.save({"stream": stream, "validation": validation, WIDE: wide}, destination)
    manifest = {"seed": SEED, "steps": args.steps, "rows_per_step": 8, "targets": args.steps * 8 * LENGTH,
                "mix": counts, "sources": audit, "fresh_books": FRESH, "reserved_books": RESERVED,
                "excluded_books": {"stream": BOOKS, "refinement-v1": PROSE_BOOKS},
                "validation": {"reference": str(args.reference), "identical_rows": True,
                               "rows": {k: len(v) for k, v in validation.items()}},
                WIDE: {name: {"rows": len(rows), "holdout_percent": known[name].holdout, "spans": wide_spans[name]}
                       for name, rows in wide.items()},
                "protected": {"groups": {g: {s: len(r) for s, r in rows.items()} for g, rows in groups.items()},
                              "token_windows": len(guard.windows), "word_spans": len(guard.shingles),
                              "word_span_width": WORDS, "whole_books": RESERVED},
                "prior_streams": prior, "sha256": sha256(destination)}
    with (args.output / "manifest.json").open("x") as out:
        out.write(json.dumps(manifest, indent=2) + "\n")
    print("Training targets", manifest["targets"], flush=True)


if __name__ == "__main__":
    main()
