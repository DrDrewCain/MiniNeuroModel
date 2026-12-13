import copy
from pathlib import Path

import pytest
import torch
from torch import nn

from scripts.code_adapter import adapter, attach, load_head
from scripts.code_tasks import Example, HEADER, batches, parse, split
from scripts.continue_local import sample
from scripts.fit_recall import corpora
from scripts.score_code import calculations
from scripts.text_quality import validate_text
from scripts.verify_code import verify
from src.tokenization.bpe_tokenizer import BPETokenizer


class ByteTokenizer(BPETokenizer):
    def encode(self, text: str, add_special_tokens: bool = False) -> list[int]:
        return list(text.encode())


@pytest.mark.parametrize("bad", ["\x00\tfoo", "text\x07foo", "\ufffd" * 24, "a" * 100 + "\x08"])
def test_bad_capture_excluded_from_training_and_evaluation(tmp_path: Path, bad: str):
    source = tmp_path / "capture.txt"
    source.write_text(bad + "\n")
    with pytest.raises(ValueError, match="binary"):
        sample(source, ByteTokenizer(), 0, source.stat().st_size, 1, 2)
    validate_text("café 🦾\r\n\treturn value", source)
    assert [p.name for p in corpora(tmp_path)[1]] == ["gutenberg_11.txt"]


def test_code_split_preserves_layout_and_rejects_repeated_and_corrupt_tasks(tmp_path: Path):
    path = tmp_path / "data.txt"
    sections = [HEADER + f"\n### Instruction:\nTask {i}\n### Input:\n\n### Output:\n"
                + f"def f{i}():\n    return {i}\n" for i in range(8)]
    path.write_text("\n".join(sections + [sections[0], sections[1].replace("Task 1", "Task 2") + "\x00"]))
    parsed, rejected = parse(path)
    assert rejected == 1 and len(parsed) == 9
    assert parsed[0][1] == "def f0():\n    return 0"
    groups, _ = split(path, ByteTokenizer(), (2, 2, 4))
    assert len({r.answer for group in groups.values() for r in group}) == 8
    assert split(path, ByteTokenizer(), (2, 2, 4))[0] == groups
    with pytest.raises(ValueError, match="Insufficient"):
        split(path, ByteTokenizer(), (2, 2, 5))


def test_loss_mask_predicts_first_answer_from_prompt_and_excludes_right_padding():
    examples = [Example("first", (1, 2, 3), (4, 5, 6)), Example("second", (11, 12), (13, 14))]
    group, inputs, targets, mask = next(batches(examples))
    assert mask.sum() == 5
    for row, example in enumerate(group):
        assert targets[row, mask[row]].tolist() == list(example.answer)
        assert inputs[row, mask[row]].tolist() == [example.prompt[-1], *example.answer[:-1]]


def test_output_adapter_is_opt_in_and_does_not_mutate_tied_embeddings(tmp_path: Path):
    output = nn.Linear(12, 29, bias=False)
    hidden = torch.randn(4, 12)
    embedding = output.weight.detach().clone()
    head = adapter(12, 29)
    torch.testing.assert_close(attach(output, head)(hidden), output(hidden))
    with torch.no_grad():
        head[1].weight.normal_()
        head[1].bias.normal_()
    path = tmp_path / "trained.pt"
    torch.save(head.state_dict(), path)
    merged = attach(output, load_head(path, 12, 29))
    torch.testing.assert_close(merged(hidden), output(hidden) + head(hidden), atol=1e-5, rtol=1e-5)
    assert torch.equal(output.weight, embedding)
    with torch.no_grad():
        head[1].bias[0] = torch.nan
    torch.save(head.state_dict(), path)
    with pytest.raises(ValueError, match="Non-finite"):
        load_head(path, 12, 29)


def test_code_verifier_rejects_changed_scores_or_overlap():
    test = [str(i) for i in range(192)]
    tasks = {"test": test, "validation": [f"val-{i}" for i in range(96)],
             "train": [f"train-{i}" for i in range(1792)]}
    data = {name: {key: {"targets": 20, "correct": 7, "nonspace": 16, "nonspace_correct": 5,
                          "nll": 50., **({"prefix": 1} if i < 24 else {})}
                   for i, key in enumerate(test)} for name in ("05", "07", "07_with_adapter")}
    report: dict = {"schema": "minimac.code.v1", "rows": data, "summary": calculations(data, test),
                    "training": {"tasks": tasks, "best_epoch": 1, "validation_before": 4.,
                                 "validation": [{"epoch": 1, "loss": 3.}]}}
    verify(report)
    changed = copy.deepcopy(report)
    changed["training"]["tasks"]["train"][0] = test[0]
    with pytest.raises(ValueError, match="Overlapping"):
        verify(changed)
    report["rows"]["07"]["1"]["correct"] += 1
    with pytest.raises(ValueError, match="Summary"):
        verify(report)
