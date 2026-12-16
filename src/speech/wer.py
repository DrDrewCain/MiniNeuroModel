"""Word error rate on the spoken form shared with the speech labels."""
from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass

from src.speech.text import normalise


@dataclass(frozen=True)
class Errors:
    substitutions: int = 0
    deletions: int = 0
    insertions: int = 0
    words: int = 0

    @property
    def errors(self) -> int:
        return self.substitutions + self.deletions + self.insertions

    @property
    def rate(self) -> float:
        if self.words == 0:
            return 0.0 if self.errors == 0 else float(self.errors)
        return self.errors / self.words

    def __add__(self, other: Errors) -> Errors:
        return Errors(self.substitutions + other.substitutions, self.deletions + other.deletions,
                      self.insertions + other.insertions, self.words + other.words)

    def record(self) -> dict[str, float | int]:
        return {"wer": self.rate, "words": self.words, "substitutions": self.substitutions,
                "deletions": self.deletions, "insertions": self.insertions}


def align(reference: list[str], hypothesis: list[str]) -> Errors:
    rows = len(reference) + 1
    cols = len(hypothesis) + 1
    cost = [[(0, 0, 0)] * cols for _ in range(rows)]
    for i in range(1, rows):
        cost[i][0] = (0, i, 0)
    for j in range(1, cols):
        cost[0][j] = (0, 0, j)
    for i in range(1, rows):
        for j in range(1, cols):
            s, d, n = cost[i - 1][j - 1]
            same = reference[i - 1] == hypothesis[j - 1]
            options = [(s + (0 if same else 1), d, n)]
            s, d, n = cost[i - 1][j]
            options.append((s, d + 1, n))
            s, d, n = cost[i][j - 1]
            options.append((s, d, n + 1))
            cost[i][j] = min(options, key=lambda o: (sum(o), o[0]))
    s, d, n = cost[-1][-1]
    return Errors(s, d, n, len(reference))


def word_errors(reference: str, hypothesis: str) -> Errors:
    return align(normalise(reference).split(), normalise(hypothesis).split())


def corpus_errors(pairs: Iterable[tuple[str, str]]) -> Errors:
    total = Errors()
    for reference, hypothesis in pairs:
        total = total + word_errors(reference, hypothesis)
    return total
