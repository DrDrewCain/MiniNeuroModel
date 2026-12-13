"""Build local training-only prose and conversation files, with no downloads."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from collections.abc import Iterable, Iterator
from pathlib import Path


# Distinct from Gutenberg 11, which is reserved for external evaluation.
BOOKS = (1260, 1342, 1400, 145, 1661, 174, 2701, 98, 84, 768, 2600, 1228)


def paragraphs(path: Path) -> Iterator[str]:
    text = path.read_text(encoding="utf-8-sig")
    start = re.search(r"^\*\*\* START OF .*?\*\*\*", text, re.M)
    end = re.search(r"^\*\*\* END OF .*?\*\*\*", text, re.M)
    if not start or not end or start.end() >= end.start():
        raise ValueError(f"Missing book boundaries in {path.name}")
    yield from re.split(r"\n\s*\n", text[start.end():end.start()])


def clean(lines: Iterable[str]) -> Iterator[str]:
    seen: set[bytes] = set()
    for raw in lines:
        line = " ".join(raw.split())
        if not 90 <= len(line) <= 2600 or not line.endswith((".", "?", "!", "”", '"', "’")):
            continue
        if re.search(r"https?:|www\.|@|\*\*|[<>{}\\`]|project gutenberg|\d{7}", line, re.I):
            continue
        if len(re.findall("[A-Za-z]", line)) < 0.62 * len(line):
            continue
        key = hashlib.sha256(line.casefold().encode()).digest()
        if key in seen:
            continue
        seen.add(key)
        yield line


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    books = [args.root / "external" / "gutenberg" / f"gutenberg_{i}.txt" for i in BOOKS]
    dialogue = args.root / "training" / "conversation" / "openassistant.txt"
    args.output.mkdir(parents=True, exist_ok=False)
    manifest = {}
    with dialogue.open(encoding="utf-8") as source:
        prose = (line for book in books for line in paragraphs(book))
        for name, lines, inputs in (("prose", prose, books), ("dialogue", source, [dialogue])):
            path = args.output / f"{name}.txt"
            count = 0
            with path.open("x", encoding="utf-8") as target:
                for line in clean(lines):
                    target.write(line + "\n")
                    count += 1
            manifest[name] = {"paragraphs": count, "bytes": path.stat().st_size,
                              "sources": [p.name for p in inputs],
                              "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
    print(json.dumps(manifest))
    (args.output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")


if __name__ == "__main__":
    main()
