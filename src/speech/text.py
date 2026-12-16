"""Spoken-form text: one normalisation for speech labels and both sides of word error rate."""
from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable
from typing import Protocol


class Encoder(Protocol):
    def encode(self, text: str, add_special_tokens: bool = False) -> list[int]: ...


FUNCTION_WORDS = frozenset(
    "the a an and or but of to in on at for with from by as is are was were be been being it its this that these "
    "those he she they we you i me him her them us my your his our their not no so if then than there here what "
    "which who when where why how all can will would could should do does did have has had about into over "
    "after before up down out just very".split())
ABBREVIATIONS = frozenset(
    "mr mrs ms dr st jr sr vs etc prof gen col lt mt no inc co ltd fig eg ie approx dept est vol ch pp al sgt capt "
    "rev hon gov sen rep".split())
ALLOWED = re.compile(r"^[A-Za-z ,.'?!;:\"()\-]+$")
CONTRACTIONS = re.compile(r" (n't|'s|'re|'ve|'ll|'d|'m)\b")
WIKITEXT = (("@-@", "-"), ("@,@", ","), ("@.@", "."))
SENTENCE_END = re.compile(r"(?<=[.!?])[\"')]?\s+(?=[\"'(]?[A-Z])")


def normalise(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text)
    stripped = "".join(c for c in decomposed if not unicodedata.combining(c)).lower()
    stripped = re.sub(r"[‘’ʼ`]", "'", stripped)
    stripped = re.sub(r"[-‐-―_/]", " ", stripped)
    stripped = re.sub(r"[^a-z' ]", " ", stripped)
    words = (word.strip("'") for word in stripped.split())
    return " ".join(word for word in words if word)


def spoken_ids(tokenizer: Encoder, text: str) -> list[int]:
    spoken = normalise(text)
    return tokenizer.encode(" " + spoken, add_special_tokens=False) if spoken else []


def untokenize(line: str) -> str:
    text = line
    for old, new in WIKITEXT:
        text = text.replace(f" {old} ", new)
    text = text.replace("``", "\"").replace("''", "\"")
    text = CONTRACTIONS.sub(r"\1", text)
    text = re.sub(r" ([,.;:?!)])", r"\1", text)
    text = re.sub(r"\( ", "(", text)
    text = re.sub(r"\" (.*?) \"", r'"\1"', text)
    text = re.sub(r"\"\s*(.*?)\s*\"", r'"\1"', text)
    return re.sub(r"\s+", " ", text).strip()


def split_sentences(paragraph: str) -> list[str]:
    return [part.strip() for part in SENTENCE_END.split(paragraph.strip()) if part.strip()]


def english(words: list[str]) -> bool:
    lowered = [w.lower().strip(".,;:?!\"'()") for w in words]
    return sum(w in FUNCTION_WORDS for w in lowered) >= max(2, len(lowered) // 5)


def usable(sentence: str, shortest: int = 4, longest: int = 20, characters: int = 160) -> bool:
    words = sentence.split()
    if not shortest <= len(words) <= longest or len(sentence) > characters:
        return False
    if not ALLOWED.match(sentence) or sentence[-1] not in ".?!\"'":
        return False
    for word in words:
        bare = word.strip(".,;:?!\"'()")
        if len(bare) > 1 and bare.isupper():
            return False
        if bare.lower() in ABBREVIATIONS and word.rstrip("\"')").endswith("."):
            return False
        if "." in bare:
            return False
    return english(words)


class ProtectedGuard:
    def __init__(self, texts: Iterable[str], width: int = 8, shortest: int = 4) -> None:
        self.width = width
        self.shortest = shortest
        self.spans: set[int] = set()
        for text in texts:
            words = normalise(text).split()
            for size in range(shortest, width + 1):
                self.spans.update(hash(" ".join(words[i:i + size])) for i in range(len(words) - size + 1))

    def blocks(self, sentence: str) -> bool:
        words = normalise(sentence).split()
        size = min(self.width, len(words))
        if size < self.shortest:
            return False
        return any(hash(" ".join(words[i:i + size])) in self.spans for i in range(len(words) - size + 1))
