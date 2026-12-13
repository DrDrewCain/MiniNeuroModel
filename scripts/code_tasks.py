"""Prepare disjoint local programming tasks, preserving indentation and masking the prompts."""
from __future__ import annotations

import hashlib
import random
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from pathlib import Path

import torch

from scripts.refine_local import windows
from scripts.text_quality import validate_text
from src.tokenization.bpe_tokenizer import BPETokenizer

HEADER = "Below is an instruction that describes a task. Write a response that appropriately completes the request."
CONTEXT = 80
LIMIT = 128
SEED = 8172


@dataclass(frozen=True)
class Example:
    key: str
    prompt: tuple[int, ...]
    answer: tuple[int, ...]


def parse(path: Path) -> tuple[list[tuple[str, str]], int]:
    text = path.read_text(encoding="utf-8")
    records = []
    rejected = 0
    for section in text.split(HEADER):
        if not section.strip():
            continue
        try:
            validate_text(section, path)
        except ValueError:
            rejected += 1
            continue
        prompt, sep, answer = section.strip().partition("\n### Output:\n")
        if not sep or not prompt.startswith("### Instruction:\n") or "\n### Input:\n" not in prompt:
            raise ValueError("Malformed programming example")
        records.append((prompt + sep, answer.rstrip()))
    if not records:
        raise ValueError("No clean programming examples")
    return records, rejected


def split(path: Path, tok: BPETokenizer, sizes: tuple[int, int, int] = (192, 96, 1792)
          ) -> tuple[dict[str, list[Example]], dict[str, int]]:
    records, rejected = parse(path)
    random.Random(SEED).shuffle(records)
    prompts: set[str] = set()
    answers: set[str] = set()
    used: set[bytes] = set()
    audit = {"records": len(records) + rejected, "corrupt": rejected, "duplicates": 0, "overlaps": 0, "short": 0}
    groups: dict[str, list[Example]] = {}
    source = iter(records)
    # Choose test and validation first. Exclude the same answer even when the request differs.
    for name, count in zip(("test", "validation", "train"), sizes, strict=True):
        group: list[Example] = []
        for prompt, answer in source:
            question = " ".join(prompt.casefold().split())
            normalized = " ".join(answer.split())
            if question in prompts or normalized in answers:
                audit["duplicates"] += 1
                continue
            ids = tok.encode(answer)[:LIMIT]
            if len(ids) < 8:
                audit["short"] += 1
                continue
            raw = torch.tensor(ids, dtype=torch.int32).numpy().tobytes()
            if any(key in used for key in windows(raw)):
                audit["overlaps"] += 1
                continue
            used.update(windows(raw))
            prompts.add(question)
            answers.add(normalized)
            key = hashlib.sha256((prompt + answer).encode()).hexdigest()
            group.append(Example(key, tuple(tok.encode(prompt)[-CONTEXT:]), tuple(ids)))
            if len(group) == count:
                break
        if len(group) != count:
            raise ValueError(f"Insufficient unique programming examples for {name}")
        groups[name] = group
    return groups, audit


def batches(examples: Sequence[Example], size: int = 6
            ) -> Iterator[tuple[list[Example], torch.Tensor, torch.Tensor, torch.Tensor]]:
    ordered = sorted(examples, key=lambda x: len(x.prompt) + len(x.answer))
    for start in range(0, len(ordered), size):
        group = ordered[start:start + size]
        # Right padding cannot affect earlier logits in a causal transformer.
        inputs = [torch.tensor(x.prompt + x.answer) for x in group]
        packed = torch.nn.utils.rnn.pad_sequence(inputs, batch_first=True)
        pos = torch.arange(1, packed.size(1))[None]
        begin = torch.tensor([len(x.prompt) for x in group])[:, None]
        end = torch.tensor([len(x.prompt) + len(x.answer) for x in group])[:, None]
        yield group, packed[:, :-1], packed[:, 1:], (pos >= begin) & (pos < end)
