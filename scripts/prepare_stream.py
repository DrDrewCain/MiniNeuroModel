"""Build a deterministic local training stream with separate prose and general evaluations."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import torch

from scripts.fit_recall import BPETokenizer, corpora, samples
from scripts.prepare_prose import clean, paragraphs
from scripts.refine_local import exclude_overlaps, protected_windows, sample, sha256

BOOKS = (10007, 1023, 1184, 1232, 1259, 135, 1399, 1497, 15399, 16389, 1727, 20203, 205, 2148,
         219, 23, 25344, 2554, 2591, 2641, 2680, 2814, 2852, 37106, 43, 45, 46, 55, 64317, 730)
UNSEEN = (16, 36, 120)
LENGTH = 256


def prose_test(root: Path, tokenizer: BPETokenizer) -> dict[str, torch.Tensor]:
    books = root / "external/gutenberg"
    paths = [books / f"gutenberg_{i}.txt" for i in UNSEEN]
    return {p.name: sample(p, tokenizer, p.stat().st_size // 5, p.stat().st_size, 32, LENGTH)
            for p in paths}


def ranges(size: int, start: int, stop: int, parts: int) -> list[tuple[int, int]]:
    """Skip the first quarter of each shard, including the runs at the start of the old shards."""
    if not 0 <= start < stop <= 85 or parts < 1:
        raise ValueError("Invalid training region")
    edges = [size * (start * parts + i * (stop - start)) // (100 * parts) for i in range(parts + 1)]
    return [(a + (b - a) // 4, b) for a, b in zip(edges, edges[1:])]


def collect(path: Path, tokenizer: BPETokenizer, count: int, start: int, stop: int,
            protected: set[bytes], seen: set[bytes], *, later: bool = False) -> tuple[torch.Tensor, dict[str, object]]:
    regions = ranges(path.stat().st_size, start, stop, 32)
    if later:
        regions = [((a + b) // 2, b) for a, b in regions]
    per_part = (count + count // 16 + len(regions) - 1) // len(regions)
    rows = torch.cat([sample(path, tokenizer, a, b, per_part, LENGTH) for a, b in regions])
    filtered, audit = exclude_overlaps(rows, protected, seen)
    if len(filtered) < count:
        raise ValueError(f"Too few new examples in {path.name}")
    order = torch.randperm(len(filtered))[:count]
    return filtered[order], {"audit": audit, "rows": count, "regions": regions, "sha256": sha256(path)}


def pack_books(root: Path, destination: Path) -> None:
    sources = [root / "external/gutenberg" / f"gutenberg_{i}.txt" for i in BOOKS]
    with destination.open("x", encoding="utf-8") as out:
        for paragraph in clean(text for source in sources for text in paragraphs(source)):
            out.write(paragraph + "\n")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, required=True)
    parser.add_argument("--dialogue", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--steps", type=int, default=4096)
    parser.add_argument("--follow-up", type=Path, help="Exclude the first stream and use new byte regions")
    args = parser.parse_args()
    if not 32 <= args.steps <= 4096:
        parser.error("Use 32 to 4096 steps")
    root = args.data_root
    tok = BPETokenizer.load(str(root / "tokenizers/wikitext_8k_byte_level"))
    torch.manual_seed(196)
    torch.set_num_threads(2)
    groups = samples(root, tok)
    groups["new_prose"] = prose_test(root, tok)
    protected = protected_windows(rows for group in groups.values() for rows in group.values())
    seen: set[bytes] = set()
    parent_stream: str | None = None
    if args.follow_up:
        prior_path = args.follow_up / "batches.pt"
        previous = json.loads((args.follow_up / "manifest.json").read_text())
        if previous.get("parent_stream") or previous["sha256"] != sha256(prior_path):
            parser.error("Expected the original verified stream")
        parent_stream = previous["sha256"]
        prior = torch.load(prior_path, weights_only=True, map_location="cpu")["stream"]
        seen.update(row.tobytes() for row in prior.int().reshape(-1, LENGTH + 1).numpy())
    args.output.mkdir(parents=True, exist_ok=False)
    prose = args.output / "books.txt"
    pack_books(root, prose)
    sources = [(path, 3, 2, 42) for path in corpora(root)[0]]
    sources.extend([(prose, 1, 0, 85), (args.dialogue, 1, 0, 40)])
    if args.follow_up:
        # Each of these ranges covers two of checkpoint 05's smaller shards.
        # Starting at 25% uses the interior of the first of each pair.
        sources = [(path, 4, 65, 85) for path in corpora(root)[0]]
        # The original book stream sampled only the first portion after each shard's 25% mark.
        sources.append((prose, 1, 0, 85))
    batches = []
    audit = {}
    for path, per_step, start, stop in sources:
        data, report = collect(path, tok, args.steps * per_step, start, stop, protected, seen,
                               later=bool(args.follow_up and path == prose))
        batches.append(data.reshape(args.steps, per_step, LENGTH + 1))
        audit[path.name] = report
        print(path.name, report["rows"], report["audit"], flush=True)
    if args.follow_up:
        # Alternate the seventh general text row between the two primary sources.
        a, b, books = batches
        extra = torch.where((torch.arange(args.steps) % 2 == 0)[:, None, None], a[:, 3:], b[:, 3:])
        batches = [a[:, :3], b[:, :3], extra, books]
    stream = torch.cat(batches, dim=1).int()
    destination = args.output / "batches.pt"
    torch.save({"stream": stream, "validation": groups["validation"]}, destination)
    manifest = {"seed": 196, "sources": audit, "books": BOOKS, "reserved_books": UNSEEN,
                "targets": args.steps * 8 * LENGTH, "sha256": sha256(destination)}
    if parent_stream is not None:
        manifest["parent_stream"] = parent_stream
    (args.output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print("Training targets", manifest["targets"], flush=True)


if __name__ == "__main__":
    main()
