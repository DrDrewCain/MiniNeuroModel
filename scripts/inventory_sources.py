from __future__ import annotations

import argparse
import hashlib
import json
from dataclasses import asdict, dataclass
from multiprocessing import Pool
from pathlib import Path
from typing import Protocol

import torch

from scripts.prepare_prose import BOOKS as PROSE_BOOKS
from scripts.prepare_stream import BOOKS, UNSEEN, ranges
from scripts.refine_local import BPETokenizer, sample, sha256

CONTROL = bytes(b for b in range(32) if b not in b"\t\n\r\f")
HIGH = bytes(range(128, 256))
REPLACEMENT = "�".encode()
LONG = 64
MARKERS = {"unk": b"<unk>", "wikitext_joiners": b" @", "xmath": b"@xmath", "xcite": b"@xcite"}
FIELDS = ("bytes", "lines", "characters", "invalid_utf8", "replacement", "control", "nul", "non_ascii",
          "long_lines", "long_bytes", "repeated_long_lines", "repeated_long_bytes", *MARKERS)
EXTERNAL_TEST = 11
GENERAL = ("wikitext.txt", "fineweb-edu.txt")
GENERAL_TRAINING_LIMIT = 85
DESCRIPTION = "Inventory local text: size, token estimates, regions read by earlier runs and file damage."
MARGIN = 65536
NOTES = {
    "wikitext.txt": "Cased WikiText-103 with <unk> and ' @-@ ' joiners. 85-100% is reserved for evaluation.",
    "fineweb-edu.txt": "Cased web text. 85-100% is reserved for evaluation.",
    "arxiv.txt": "Lowercased, space-tokenized papers with @xmath/@xcite placeholders. Never used.",
    "pubmed.txt": "Lowercased, space-tokenized papers with @xmath/@xcite placeholders. Never used. "
                  "Its repeats are consent and licence boilerplate.",
    "openassistant.txt": "Multilingual. Its cleaned copy dialogue.txt was sampled by stream-06.",
    "ultrachat.txt": "Empty file.",
    "commoncrawl_stackoverflow_com.txt (external_test)": "Known damaged capture; never a training source.",
    "wikitext2_train.txt": "Subset of WikiText-103 train, so it repeats wikitext.txt including its evaluation region.",
    "gutenberg-reserved-evaluation": "Books 16, 36, 120 and 11 are evaluation text; never training sources.",
    "gutenberg-stream-books": "Packed into books.txt for streams 06 and 07.",
    "gutenberg-refinement-v1": "Packed into refinement-v1/prose.txt.",
    "gutenberg-fresh": "Never packed into any earlier stream.",
    "writingprompts.txt": "Prompts only, without stories; most prompts repeat.",
    "code-instructions.txt": "Alpaca template; the instruction header repeats on every example.",
}
UNUSABLE = {
    "openassistant.txt": "Counted through dialogue.txt, its cleaned copy.",
    "ultrachat.txt": "Empty.",
    "commoncrawl_stackoverflow_com.txt (external_test)": "Damaged.",
    "wikitext2_train.txt": "Repeats wikitext.txt, including its evaluation region.",
    "gutenberg-stream-books": "Already sampled through books.txt.",
    "gutenberg-refinement-v1": "Already packed into refinement-v1/prose.txt.",
    "gutenberg-reserved-evaluation": "Evaluation text.",
    "books.txt (derived, stream-06/07)": "Partly sampled by two streams; fresh books are used instead.",
    "prose.txt (derived, refinement-v1)": "Packed for earlier runs.",
}


class Encoder(Protocol):
    def encode(self, text: str, add_special_tokens: bool = False) -> list[int]: ...


@dataclass(frozen=True)
class Read:
    run: str
    start: int
    rows: int
    length: int


@dataclass(frozen=True)
class Span:
    run: str
    start: int
    end: int
    rows: int
    length: int


def record(raw: bytes, counts: dict[str, int], seen: set[bytes]) -> None:
    counts["bytes"] += len(raw)
    counts["lines"] += 1
    counts["nul"] += raw.count(0)
    counts["control"] += len(raw) - len(raw.translate(None, CONTROL))
    counts["non_ascii"] += len(raw) - len(raw.translate(None, HIGH))
    counts["replacement"] += raw.count(REPLACEMENT)
    for key, marker in MARKERS.items():
        counts[key] += raw.count(marker)
    try:
        counts["characters"] += len(raw.decode("utf-8"))
    except UnicodeDecodeError:
        counts["invalid_utf8"] += 1
        counts["characters"] += len(raw.decode("utf-8", errors="replace"))
    line = raw.strip()
    if len(line) < LONG:
        return
    counts["long_lines"] += 1
    counts["long_bytes"] += len(line)
    digest = hashlib.blake2b(line, digest_size=8).digest()
    if digest in seen:
        counts["repeated_long_lines"] += 1
        counts["repeated_long_bytes"] += len(line)
        return
    seen.add(digest)


def scan_all(paths: list[Path]) -> dict[str, int]:
    counts = dict.fromkeys(FIELDS, 0)
    seen: set[bytes] = set()
    for path in paths:
        with path.open("rb") as source:
            for raw in source:
                record(raw, counts, seen)
    return counts


def scan(path: Path) -> dict[str, int]:
    return scan_all([path])


def problems(counts: dict[str, int]) -> list[str]:
    found = []
    if counts["invalid_utf8"]:
        found.append("invalid UTF-8")
    if counts["nul"] or counts["control"] * 100_000 > counts["bytes"]:
        found.append("binary or control bytes")
    if counts["replacement"] * 10_000 > counts["characters"]:
        found.append("replacement characters")
    if counts["repeated_long_bytes"] * 20 > counts["long_bytes"]:
        found.append("heavy duplication")
    return found


def edges(size: int, start: int, stop: int, shards: int) -> list[int]:
    return [size * (start * shards + i * (stop - start)) // (100 * shards) for i in range(shards + 1)]


def general_reads(size: int) -> list[Read]:
    reads = [Read("general-next-token-01", 0, 96, 128), Read("general-next-token-02", 0, 384, 256)]
    reads += [Read("general-next-token-03", a, 144, 256) for a in edges(size, 2, 42, 32)[:-1]]
    reads += [Read("general-next-token-05", a, 88, 256) for a in edges(size, 65, 85, 64)[:-1]]
    reads += [Read("stream-06", a, 408, 256) for a, _ in ranges(size, 2, 42, 32)]
    reads += [Read("stream-07", a, 408, 256) for a, _ in ranges(size, 65, 85, 32)]
    return reads + [Read("prefix-recall-01", a, 26, 256) for a in edges(size, 63, 65, 16)[:-1]]


def book_reads(size: int) -> list[Read]:
    regions = ranges(size, 0, 85, 32)
    return ([Read("stream-06", a, 136, 256) for a, _ in regions]
            + [Read("stream-07", (a + b) // 2, 102, 256) for a, b in regions])


def dialogue_reads(size: int) -> list[Read]:
    return [Read("stream-06", a, 136, 256) for a, _ in ranges(size, 0, 40, 32)]


def unrecorded_zone(size: int) -> list[tuple[int, int]]:
    shards = edges(size, 2, 42, 32)
    return [(a, a + (b - a) // 4) for a, b in zip(shards, shards[1:])]


def consumed_end(path: Path, tokenizer: Encoder, read: Read) -> int:
    required = read.rows * (read.length + 1)
    count = 0
    with path.open("rb") as source:
        source.seek(read.start)
        if read.start:
            source.readline()
        while count < required:
            raw = source.readline()
            if not raw:
                break
            line = raw.decode("utf-8").strip()
            if line:
                count += len(tokenizer.encode(line, add_special_tokens=True))
        return source.tell()


def replay(path: Path, tokenizer: Encoder, reads: list[Read]) -> list[Span]:
    return [Span(read.run, read.start, consumed_end(path, tokenizer, read), read.rows, read.length) for read in reads]


def merged(spans: list[tuple[int, int]]) -> list[tuple[int, int]]:
    result: list[tuple[int, int]] = []
    for start, end in sorted(spans):
        if result and start <= result[-1][1]:
            result[-1] = (result[-1][0], max(result[-1][1], end))
            continue
        result.append((start, end))
    return result


def blocked(spans: list[Span], size: int, margin: int = MARGIN) -> list[tuple[int, int]]:
    return merged([(max(0, span.start - margin), min(size, span.end + margin)) for span in spans])


def free_bytes(limit: int, used: list[tuple[int, int]]) -> int:
    return limit - sum(max(0, min(end, limit) - start) for start, end in merged(used) if start < limit)


def overlaps(span: tuple[int, int], used: list[tuple[int, int]]) -> bool:
    return any(start < span[1] and span[0] < end for start, end in used)


def history(path: Path, tokenizer: Encoder, name: str) -> tuple[list[Span], list[tuple[int, int]], int]:
    size = path.stat().st_size
    if name in GENERAL:
        spans = replay(path, tokenizer, general_reads(size))
        return spans, merged(blocked(spans, size) + unrecorded_zone(size)), size * GENERAL_TRAINING_LIMIT // 100
    if name.startswith("books.txt"):
        spans = replay(path, tokenizer, book_reads(size))
        return spans, blocked(spans, size), size
    if name.startswith("dialogue.txt"):
        spans = replay(path, tokenizer, dialogue_reads(size))
        return spans, blocked(spans, size), size
    return [], [], size


def bytes_per_token(paths: list[Path], tokenizer: BPETokenizer, probes: int = 8, window: int = 262144) -> float:
    total_bytes = total_tokens = 0
    for path in paths:
        size = path.stat().st_size
        for index in range(probes):
            with path.open("rb") as source:
                source.seek(size * index // probes)
                if index:
                    source.readline()
                raw = source.read(window)
            lines = [line.strip() for line in raw.decode("utf-8", errors="replace").split("\n")[:-1]]
            total_bytes += sum(len(line.encode()) + 1 for line in lines if line)
            total_tokens += sum(len(tokenizer.encode(line, add_special_tokens=True)) for line in lines if line)
    if not total_tokens:
        raise ValueError("No text to measure")
    return total_bytes / total_tokens


def verify_replay(path: Path, tokenizer: BPETokenizer, stored: torch.Tensor, read: Read) -> dict[str, int]:
    rows = sample(path, tokenizer, read.start, path.stat().st_size, read.rows, read.length).int()
    known = {row.tobytes() for row in stored.reshape(-1, read.length + 1).numpy()}
    found = sum(row.tobytes() in known for row in rows.numpy())
    return {"regenerated_rows": len(rows), "found_in_stored_stream": found}


def gutenberg_groups(root: Path) -> dict[str, list[Path]]:
    folder = root / "external/gutenberg"
    numbers = sorted(int(path.stem.split("_")[1]) for path in folder.glob("gutenberg_*.txt"))
    excluded = set(BOOKS) | set(PROSE_BOOKS) | set(UNSEEN) | {EXTERNAL_TEST}
    groups = {"gutenberg-stream-books": BOOKS, "gutenberg-refinement-v1": PROSE_BOOKS,
              "gutenberg-reserved-evaluation": (*UNSEEN, EXTERNAL_TEST),
              "gutenberg-fresh": tuple(n for n in numbers if n not in excluded)}
    return {name: [folder / f"gutenberg_{n}.txt" for n in books] for name, books in groups.items()}


def catalogue(root: Path, workspace: Path) -> dict[str, list[Path]]:
    files = {"wikitext.txt": "training/general/wikitext.txt", "fineweb-edu.txt": "training/general/fineweb-edu.txt",
             "arxiv.txt": "training/science/arxiv.txt", "pubmed.txt": "training/science/pubmed.txt",
             "openassistant.txt": "training/conversation/openassistant.txt",
             "ultrachat.txt": "training/conversation/ultrachat.txt",
             "writingprompts.txt": "training/creative/writingprompts.txt",
             "bookcorpus.txt": "training/creative/bookcorpus.txt",
             "code-instructions.txt": "training/code/code-instructions.txt", "gsm8k.txt": "training/math/gsm8k.txt",
             "reddit_posts.txt": "external/reddit/reddit_posts.txt",
             "commoncrawl_medium_com.txt": "external/commoncrawl/commoncrawl_medium_com.txt",
             "commoncrawl_stackoverflow_com.txt (external)": "external/commoncrawl/commoncrawl_stackoverflow_com.txt",
             "commoncrawl_stackoverflow_com.txt (external_test)":
                 "external_test/commoncrawl/commoncrawl_stackoverflow_com.txt",
             "wikitext2_train.txt": "raw/wikitext2_train.txt"}
    result = {name: [root / relative] for name, relative in files.items()}
    result.update(gutenberg_groups(root))
    result["books.txt (derived, stream-06/07)"] = [workspace / "data/stream-06/books.txt"]
    result["dialogue.txt (derived, refinement-v1)"] = [workspace / "data/refinement-v1/dialogue.txt"]
    result["prose.txt (derived, refinement-v1)"] = [workspace / "data/refinement-v1/prose.txt"]
    return result


def describe(name: str, paths: list[Path], counts: dict[str, int], tokenizer: BPETokenizer) -> dict[str, object]:
    size = sum(path.stat().st_size for path in paths)
    entry: dict[str, object] = {"files": [str(path) for path in paths], "bytes": size, "damage": counts,
                                "problems": problems(counts) if size else ["empty"], "note": NOTES.get(name, "")}
    if not size:
        return {**entry, "estimated_tokens": 0}
    ratio = bytes_per_token(paths, tokenizer)
    unique = 1 - counts["repeated_long_bytes"] / size
    entry.update({"bytes_per_token": round(ratio, 3), "estimated_tokens": round(size / ratio)})
    if len(paths) > 1:
        usable = 0 if name in UNUSABLE else round(size * unique / ratio)
        return {**entry, "usable_tokens": usable, "usable_reason": UNUSABLE.get(name, "Never sampled.")}
    spans, used, limit = history(paths[0], tokenizer, name)
    read_bytes = sum(span.end - span.start for span in spans)
    usable = 0 if name in UNUSABLE else free_bytes(limit, used)
    entry.update({"sha256": sha256(paths[0]), "reads": [asdict(span) for span in spans], "read_bytes": read_bytes,
                  "read_tokens": round(read_bytes / ratio), "training_limit_bytes": limit, "blocked": used,
                  "usable_bytes": usable, "usable_tokens": round(usable * unique / ratio),
                  "usable_reason": UNUSABLE.get(name, "Bytes below the training limit outside every blocked span, "
                                                      "less repeated lines.")})
    return entry


def main() -> None:
    parser = argparse.ArgumentParser(description=DESCRIPTION)
    parser.add_argument("--data-root", type=Path, required=True)
    parser.add_argument("--workspace", type=Path, default=Path("."))
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Choose a new output file")
    tok = BPETokenizer.load(str(args.data_root / "tokenizers/wikitext_8k_byte_level"))
    sources = catalogue(args.data_root, args.workspace)
    with Pool(args.workers) as pool:
        scanned = dict(zip(sources, pool.map(scan_all, list(sources.values()))))
    report = {name: describe(name, paths, scanned[name], tok) for name, paths in sources.items()}
    stream = torch.load(args.workspace / "data/stream-06/batches.pt", weights_only=True, map_location="cpu")["stream"]
    wikitext = args.data_root / "training/general/wikitext.txt"
    first = next(read for read in general_reads(wikitext.stat().st_size) if read.run == "stream-06")
    summary = {"replay_check": {"source": "wikitext.txt", "read": asdict(first),
                                **verify_replay(wikitext, tok, stream[:, :3], first)},
               "unrecorded": "general-next-token-04 has no metrics.json: at most 192 steps of 8 rows "
                             "(393,216 targets) from an unknown region. The first quarter of every 2-42% "
                             "shard of both general corpora is blocked for it.",
               "thresholds": {"replacement_per_character": 1e-4, "control_per_byte": 1e-5,
                              "repeated_long_line_bytes": 0.05, "long_line_bytes": LONG, "margin_bytes": MARGIN},
               "sources": report}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x") as out:
        out.write(json.dumps(summary, indent=2) + "\n")
    keys = ("bytes", "estimated_tokens", "read_tokens", "usable_tokens", "problems")
    print(json.dumps({name: {k: entry.get(k) for k in keys} for name, entry in report.items()}, indent=1))


if __name__ == "__main__":
    main()
