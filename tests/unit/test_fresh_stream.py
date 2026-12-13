import json
import random
from pathlib import Path

import numpy as np
import pytest
import torch

from scripts.inventory_sources import Read, Span, blocked, consumed_end, free_bytes, merged, overlaps, problems, scan
from scripts.prepare_fresh import (BOOKS, FRESH, PROSE_BOOKS, RESERVED, WIDE, Guard, Source, allocate, collect,
                                   drop_shared_words, read_rows, shingles, words)
from scripts.refine_local import protected_windows

DATA = Path.home() / "Custom_ML_Agent/data"
STREAMS = Path(__file__).resolve().parents[2] / "data"
VOCABULARY = [f"w{i}" for i in range(1, 200)]


class WordEncoder:
    def encode(self, text: str, add_special_tokens: bool = False) -> list[int]:
        ids = [VOCABULARY.index(word) + 1 if word in VOCABULARY else 1 for word in text.split()]
        return ids + [0] if add_special_tokens else ids


def table() -> list[bytes]:
    return [b" "] + [(word + " ").encode() for word in VOCABULARY]


def write_lines(path: Path, lines: list[str]) -> Path:
    path.write_text("".join(line + "\n" for line in lines), encoding="utf-8")
    return path


def clean_lines(count: int) -> list[str]:
    return [f"Paragraph {i} describes a distinct and ordinary sentence about topic number {i * 7}."
            for i in range(count)]


def random_line(generator: random.Random, count: int) -> str:
    return " ".join(generator.choice(VOCABULARY) for _ in range(count))


def test_damage_check_rejects_replacement_characters_and_accepts_clean_text(tmp_path: Path):
    clean = write_lines(tmp_path / "clean.txt", clean_lines(200))
    assert problems(scan(clean)) == []
    damaged = write_lines(tmp_path / "damaged.txt", [line[:40] + "��" + line[40:] for line in clean_lines(200)])
    counts = scan(damaged)
    assert counts["replacement"] == 400
    assert "replacement characters" in problems(counts)


def test_damage_check_rejects_binary_bytes_invalid_encoding_and_heavy_duplication(tmp_path: Path):
    binary = tmp_path / "binary.bin"
    binary.write_bytes(b"".join(line.encode() + b"\x00\x01\n" for line in clean_lines(50)))
    assert "binary or control bytes" in problems(scan(binary))
    invalid = tmp_path / "invalid.txt"
    invalid.write_bytes(b"".join(line.encode() + b"\xff\xfe\n" for line in clean_lines(50)))
    assert "invalid UTF-8" in problems(scan(invalid))
    repeated = write_lines(tmp_path / "repeated.txt", clean_lines(20) * 5)
    counts = scan(repeated)
    assert counts["repeated_long_lines"] == 80
    assert "heavy duplication" in problems(counts)


def test_collect_drops_prior_rows_protected_windows_damaged_and_repeated_lines(tmp_path: Path):
    generator = random.Random(4)
    protected_line = random_line(generator, 300)
    lines = [random_line(generator, 30) for _ in range(600)]
    lines[70] = protected_line
    for index in range(40, 60):
        lines[index] = lines[index][:20] + "\ufffd" * 5
    repeated = random_line(generator, 40)
    for index in range(100, 112):
        lines[index] = repeated
    source = Source("synthetic.txt", write_lines(tmp_path / "synthetic.txt", lines), (0, 100), (0, 0), 0)
    encoder = WordEncoder()
    protected_row = torch.tensor(encoder.encode(protected_line)[:257]).reshape(1, 257)
    guard = Guard(protected_windows([protected_row]), set(), table())
    candidates = read_rows(source.path, encoder, 0, source.path.stat().st_size, 24, set()).rows
    earlier = {row.tobytes() for row in candidates[:6].numpy()}
    rows, audit = collect(source, encoder, 12, guard, set(earlier), torch.Generator().manual_seed(2), reserve=1)
    assert audit["candidates"] == 24
    assert audit["duplicates"] == 6
    overlaps = audit["overlaps"]
    assert isinstance(overlaps, int) and overlaps >= 1
    assert audit["damaged_lines"] == 20
    assert audit["repeated_lines"] == 11
    assert not earlier.intersection(row.tobytes() for row in rows.numpy())
    assert len({row.tobytes() for row in rows.numpy()}) == len(rows) == 12
    assert not guard.windows.intersection(protected_windows([rows]))


def test_collect_carries_a_short_part_forward_to_later_parts(tmp_path: Path):
    generator = random.Random(6)
    sparse = ["x" * 400 + " " + "y" * 400 for _ in range(120)]
    dense = [random_line(generator, 30) for _ in range(500)]
    source = Source("uneven.txt", write_lines(tmp_path / "uneven.txt", sparse + dense), (0, 100), (0, 0), 0)
    guard = Guard(set(), set(), table())
    rows, audit = collect(source, WordEncoder(), 32, guard, set(), torch.Generator().manual_seed(3), part_rows=8)
    assert len(rows) == 32
    short = audit["short_parts"]
    assert isinstance(short, int) and short >= 1
    with pytest.raises(ValueError, match="Insufficient"):
        read_rows(source.path, WordEncoder(), 0, source.path.stat().st_size // 4, 9, None)


def test_word_spans_catch_protected_text_that_token_windows_miss():
    generator = random.Random(9)
    passage = random_line(generator, 60).split()
    wrapped = torch.tensor([id_ for i in range(0, 60, 10) for id_ in WordEncoder().encode(" ".join(passage[i:i + 10]),
                                                                                         add_special_tokens=True)])
    guard = Guard(protected_windows([wrapped[None, :64]]), set(shingles(words(" ".join(passage)))), table())
    filler = WordEncoder().encode(random_line(generator, 300))
    leaked = torch.tensor(filler[:100] + WordEncoder().encode(" ".join(passage[5:25])) + filler[100:237])[None]
    clean = torch.tensor(filler[:257])[None]
    rows = torch.cat([leaked, clean])
    assert not guard.windows.intersection(protected_windows([leaked]))
    kept, shared = drop_shared_words(rows, guard)
    assert shared == 1
    torch.testing.assert_close(kept, clean)


def test_replayed_reads_block_exactly_the_bytes_an_earlier_sample_consumed(tmp_path: Path):
    generator = random.Random(8)
    path = write_lines(tmp_path / "earlier.txt", [random_line(generator, 30) for _ in range(300)])
    size = path.stat().st_size
    read = Read("earlier", size // 3, 5, 256)
    end = consumed_end(path, WordEncoder(), read)
    assert end == read_rows(path, WordEncoder(), read.start, size, 5, None).end
    spans = blocked([Span("earlier", read.start, end, 5, 256)], size, margin=0)
    assert overlaps((read.start + 10, read.start + 20), spans)
    assert overlaps((end - 1, end + 100), spans)
    assert not overlaps((end, end + 100), spans)
    assert not overlaps((0, read.start), spans)
    assert merged([(12, 15), (0, 5), (3, 9)]) == [(0, 9), (12, 15)]
    assert free_bytes(20, [(0, 9), (12, 15), (18, 30)]) == 6


def test_allocation_and_book_lists_are_exact_and_disjoint():
    counts = allocate({"a": 3, "b": 3, "c": 1, "d": 1}, 8 * 1001)
    assert sum(counts.values()) == 8008
    assert counts["a"] == counts["b"] == 3003
    assert abs(counts["c"] - 1001) <= 1
    assert len(set(FRESH)) == len(FRESH) == 54
    assert not set(FRESH) & (set(BOOKS) | set(PROSE_BOOKS) | set(RESERVED))


def window_hashes(rows: np.ndarray, width: int = 32) -> np.ndarray:
    coefficients = np.random.default_rng(31).integers(1, 1 << 62, size=width, dtype=np.uint64) * 2 + 1
    count = rows.shape[1] - width + 1
    hashes = np.zeros((rows.shape[0], count), dtype=np.uint64)
    for offset in range(width):
        hashes += rows[:, offset:offset + count].astype(np.uint64) * coefficients[offset]
    flat: np.ndarray = hashes.ravel()
    return flat


@pytest.mark.skipif(not (DATA / "tokenizers").exists() or not (STREAMS / "stream-07").exists(),
                    reason="local corpora and earlier streams are not present")
def test_stream_08_rows_are_new_and_never_touch_protected_text():
    from scripts.fit_recall import samples
    from scripts.prepare_stream import prose_test
    from scripts.refine_local import BPETokenizer

    data = torch.load(STREAMS / "stream-08/batches.pt", weights_only=True)
    manifest = json.loads((STREAMS / "stream-08/manifest.json").read_text())
    stream = data["stream"].reshape(-1, 257).numpy()
    assert manifest["targets"] == stream.shape[0] * 256
    reference = torch.load(STREAMS / "stream-07/batches.pt", weights_only=True)["validation"]
    assert all(torch.equal(reference[k], data["validation"][k]) for k in reference)
    stored = [torch.load(STREAMS / name / "batches.pt", weights_only=True)["stream"]
              for name in ("stream-06", "stream-07")]
    earlier = {row.tobytes() for rows in stored for row in rows.reshape(-1, 257).numpy()}
    assert len({row.tobytes() for row in stream}) == len(stream)
    assert not earlier.intersection(row.tobytes() for row in stream)
    tok = BPETokenizer.load(str(DATA / "tokenizers/wikitext_8k_byte_level"))
    groups = samples(DATA, tok)
    groups["new_prose"] = prose_test(DATA, tok)
    protected = [rows.int().numpy() for group in groups.values() for rows in group.values()]
    protected += [rows.int().numpy() for rows in data[WIDE].values()]
    keys = np.unique(np.concatenate([window_hashes(rows) for rows in protected]))
    for start in range(0, len(stream), 16384):
        assert not np.isin(window_hashes(stream[start:start + 16384]), keys).any()
