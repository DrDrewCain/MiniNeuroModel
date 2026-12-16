import json
import tarfile
from pathlib import Path

import pytest
import torch

from scripts.assess_wording import EXTRA, TRANSFER
from scripts.ground_world import HELD_OUT, QUESTIONS, balanced_questions

from scripts.prepare_stream import BOOKS, UNSEEN, ranges
from scripts.package_edge import RUNTIME, package, sha256
from scripts.prepare_prose import BOOKS as PREVIOUS
from scripts.probe_fluency import PROMPTS, repetition
from scripts.score_language import paired_delta


def test_balanced_questions_exclude_all_benchmark_prompts():
    reserved = {q for group in QUESTIONS for q in group[-HELD_OUT:]}
    reserved.update(q for group in (EXTRA, TRANSFER) for prompts in group.values() for q in prompts)
    for questions in balanced_questions():
        assert len(questions) == len(set(questions)) == 63
        assert not reserved.intersection(questions)


def test_new_data_and_evaluation_are_separate():
    assert len(set(BOOKS)) == len(BOOKS)
    assert not (set(BOOKS) | set(UNSEEN)).intersection((*PREVIOUS, 11))
    assert not set(BOOKS).intersection(UNSEEN)
    regions = ranges(1000000, 2, 42, 32)
    assert len(regions) == 32
    for i, (a, b) in enumerate(regions):
        assert a == 20000 + i * 12500 + 3125
        assert a < b <= 20000 + (i + 1) * 12500
    with pytest.raises(ValueError):
        ranges(500000, 0, 90, 16)


def test_resampling_preserves_all_source_weights():
    scores = torch.tensor([[1.] * 16, [2.] * 16, [6.] * 16])
    assert paired_delta(scores) == {"delta_points": 3.0, "interval_95": [3.0, 3.0]}
    with pytest.raises(ValueError):
        paired_delta(torch.empty(0, 4))


def test_generated_span_counts_track_overlapping_repeats_and_short_answers():
    assert len(set(PROMPTS)) == len(PROMPTS) == 20
    assert repetition([]) == (0, 0)
    assert repetition([1, 2, 3]) == (0, 0)
    assert repetition([1, 2, 1, 2, 1, 2]) == (1, 3)
    assert repetition([3, 3, 3, 3, 3, 3]) == (2, 3)


def test_kit_excludes_private_state_and_never_overwrites_a_previous_build(tmp_path: Path):
    run = tmp_path / "checkpoints/example"
    model = tmp_path / "checkpoints/base"
    model.mkdir(parents=True)
    run.mkdir()
    for folder, weights in (("reader", "reader.pt"), ("policy", "student.pt")):
        (run / folder).mkdir()
        (run / folder / weights).touch()
        (run / folder / "metrics.json").touch()
    paths = [run / "learned.pt", model / "model.pt", model / "language-adapter.pt", model / "dynamics.pt"]
    for path in paths:
        path.write_text(path.name)
    (run / "metrics.json").write_text(json.dumps({"checkpoints": {
        str(path.relative_to(tmp_path)): sha256(path) for path in paths}}))
    for folder, modules in RUNTIME.items():
        (tmp_path / folder).mkdir(parents=True, exist_ok=True)
        for name in modules:
            (tmp_path / folder / f"{name}.py").touch()
    for path in [run / "wording.json", run / "performance.json", model / "metrics.json", model / "comparison.json",
                 run / "local-learning.pt", run.parent / "preferences.sqlite",
                 tmp_path / "merges.json", tmp_path / "vocab.json", tmp_path / "config.json",
                 tmp_path / "EDGE.md", tmp_path / "requirements-edge.txt", tmp_path / "LICENSE"]:
        path.touch()
    archive = tmp_path / "export.tar"
    clip = tmp_path / "sample.wav"
    clip.touch()
    package(tmp_path, run, tmp_path, clip, archive)
    with tarfile.open(archive) as saved:
        names = saved.getnames()
        assert "minimac-edge/checkpoints/example/learned.pt" in names
        assert "minimac-edge/performance.json" in names
        assert all("local-learning" not in name and "preferences" not in name for name in names)
        assert all(member.isfile() for member in saved)
    with pytest.raises(FileExistsError):
        package(tmp_path, run, tmp_path, clip, archive)
