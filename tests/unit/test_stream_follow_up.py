import json
import sys
from pathlib import Path

import pytest
import torch

import scripts.prepare_stream as prepare_stream
from scripts.prepare_stream import LENGTH


class Tokenizer:
    @staticmethod
    def load(path: str) -> "Tokenizer":
        return Tokenizer()


def collect(path: Path, tokenizer: Tokenizer, count: int, start: int, stop: int, protected: set[bytes],
            seen: set[bytes], *, later: bool = False) -> tuple[torch.Tensor, dict[str, object]]:
    return torch.randint(0, 50, (count, LENGTH + 1)), {"audit": {}, "rows": count}


@pytest.fixture
def stream(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    shards = [tmp_path / "shard_a.txt", tmp_path / "shard_b.txt"]
    validation = {"prose": torch.zeros(2, LENGTH + 1, dtype=torch.int32)}
    monkeypatch.setattr(prepare_stream, "BPETokenizer", Tokenizer)
    monkeypatch.setattr(prepare_stream, "samples", lambda root, tokenizer: {"validation": validation})
    monkeypatch.setattr(prepare_stream, "prose_test", lambda root, tokenizer: {})
    monkeypatch.setattr(prepare_stream, "protected_windows", lambda rows: set())
    monkeypatch.setattr(prepare_stream, "corpora", lambda root: (shards,))
    monkeypatch.setattr(prepare_stream, "pack_books", lambda root, destination: destination.write_text("book\n"))
    monkeypatch.setattr(prepare_stream, "collect", collect)
    monkeypatch.setattr(torch, "set_num_threads", lambda threads: None)
    return tmp_path


def prepare(root: Path, monkeypatch: pytest.MonkeyPatch, output: str, *follow_up: str) -> dict[str, object]:
    monkeypatch.setattr(sys, "argv", ["prepare_stream", "--data-root", str(root), "--dialogue",
                                      str(root / "dialogue.txt"), "--output", str(root / output), "--steps", "32",
                                      *follow_up])
    with torch.random.fork_rng():
        prepare_stream.main()
    manifest: dict[str, object] = json.loads((root / output / "manifest.json").read_text())
    return manifest


def test_only_a_follow_up_stream_names_the_stream_it_follows(stream: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    first = prepare(stream, monkeypatch, "first")
    assert "parent_stream" not in first
    second = prepare(stream, monkeypatch, "second", "--follow-up", str(stream / "first"))
    assert second["parent_stream"] == first["sha256"] != second["sha256"]
    assert torch.load(stream / "second" / "batches.pt", weights_only=True)["stream"].shape == (32, 8, LENGTH + 1)
    with pytest.raises(SystemExit) as refused:
        prepare(stream, monkeypatch, "third", "--follow-up", str(stream / "second"))
    assert refused.value.code == 2 and not (stream / "third").exists()
