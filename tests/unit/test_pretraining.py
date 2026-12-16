from types import SimpleNamespace

import pytest
import torch
from torch import nn

from scripts.generate import generate_text
from scripts.pretrain import TextDataset, collate_fn, train_epoch
from src.tokenization.bpe_tokenizer import BPETokenizer


class NextToken(nn.Module):
    def __init__(self):
        super().__init__()
        self.scale = nn.Parameter(torch.tensor(5.0))

    def forward(self, ids):
        return self.scale * nn.functional.one_hot((ids + 1) % 5, 5).float(), None, None


class FixedTokenizer(BPETokenizer):
    def encode(self, text: str, add_special_tokens: bool = False) -> list[int]:
        return [1, 2, 3, 4] if text == "abc" else [4, 0]


def test_labels_shift_once_and_padding_is_ignored(tmp_path):
    source = tmp_path / "text.txt"
    source.write_text("abc\nd\n", encoding="utf-8")
    dataset = TextDataset(str(source), FixedTokenizer())
    batch = collate_fn([dataset[0], dataset[1]])
    model = NextToken()
    optimizer = torch.optim.SGD(model.parameters(), lr=0)
    loss = train_epoch(model, [batch], optimizer, "cpu", 1)
    assert loss == pytest.approx(torch.log1p(4 * torch.exp(torch.tensor(-5.0))).item(), abs=1e-6)


def test_short_final_accumulation_group_updates_and_reports_loss_per_token():
    model = NextToken()
    optimizer = torch.optim.SGD(model.parameters(), lr=0.1)
    first = {"input_ids": torch.tensor([[1, 2, 3]]), "labels": torch.tensor([[2, 3, 4]])}
    last = {"input_ids": torch.tensor([[1]]), "labels": torch.tensor([[3]])}
    loss = train_epoch(model, [first, last], optimizer, "cpu", 1, grad_accumulation_steps=4)
    expected = torch.log1p(4 * torch.exp(torch.tensor(-5.0))).item() + 5 / 4
    assert loss == pytest.approx(expected, abs=1e-6)
    assert model.scale.item() < 5.0
    assert model.scale.grad is None


def test_generation_does_not_append_document_end_to_prompt():
    tokenizer = SimpleNamespace(encode=lambda text, add_special_tokens=False: [1, 0] if add_special_tokens else [1],
                                decode=lambda ids, **kwargs: ids)
    model = SimpleNamespace(eval=lambda: None, generate=lambda ids: ids)
    assert generate_text(model, tokenizer, "prompt", "cpu") == [1]
    with pytest.raises(ValueError, match="Prompt"):
        generate_text(model, SimpleNamespace(encode=lambda *args, **kwargs: []), "", "cpu")
