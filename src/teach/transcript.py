"""The lesson transcript format: one state line, then exchanges between two speaker tags."""
from __future__ import annotations

import re
from collections.abc import Sequence

from src.speech.text import normalise
from src.teach.facts import Claim
from src.teach.forms import NUMBERS, phrase
from src.teach.scene import BEARINGS, HALF, MOVES, STATUSES, State

PERSON = "Person:"
ROBOT = "Robot:"
DOCKED = "here"
STILL = "none"
WORD_PATTERN = "|".join(("half",) + NUMBERS[1:])
STATE_PATTERN = re.compile(
    rf"Ahead ({WORD_PATTERN}), left ({WORD_PATTERN}), right ({WORD_PATTERN}), behind ({WORD_PATTERN})\. "
    rf"Dock (?:({DOCKED})|({WORD_PATTERN}) ({'|'.join(sorted(BEARINGS, key=len, reverse=True))}))\. "
    rf"Last ({STILL}|{'|'.join(sorted(MOVES, key=len, reverse=True))})\. "
    rf"({'|'.join(status.capitalize() for status in STATUSES)})\.")
SLOT = re.compile(r"\{(\w+)\}")
SENTENCE_START = re.compile(r"(?:^|[.!?] )$")


def word(value: int) -> str:
    if value == HALF:
        return "half"
    if value < 2 or value % 2 or value // 2 >= len(NUMBERS):
        raise ValueError(f"No state word for level {value}")
    return NUMBERS[value // 2]


def value_of(text: str) -> int:
    return HALF if text == "half" else 2 * NUMBERS.index(text)


def state_line(state: State) -> str:
    ahead, right, behind, left = (word(value) for value in state.ranges)
    if (state.dock is None) != (state.bearing is None):
        raise ValueError("Dock distance and bearing must both be present or both absent")
    dock = DOCKED if state.dock is None else f"{word(state.dock)} {state.bearing}"
    return (f"Ahead {ahead}, left {left}, right {right}, behind {behind}. Dock {dock}. "
            f"Last {state.move or STILL}. {state.status.capitalize()}.")


def parse_state(line: str) -> State:
    found = STATE_PATTERN.fullmatch(line)
    if found is None:
        raise ValueError(f"Not a state line: {line!r}")
    ahead, left, right, behind, docked, distance, bearing, move, status = found.groups()
    return State((value_of(ahead), value_of(right), value_of(behind), value_of(left)),
                 None if docked else value_of(distance), None if docked else bearing,
                 None if move == STILL else move, status.lower())


def prompt(line: str, question: str, history: Sequence[tuple[str, str]] = ()) -> str:
    turns = "".join(f"{PERSON} {asked}\n{ROBOT} {said}\n" for asked, said in history)
    opening = f"{line}\n" if line else ""
    return f"{opening}{turns}{PERSON} {question}\n{ROBOT}"


def lesson(line: str, exchanges: Sequence[tuple[str, str]]) -> str:
    return line + "".join(f"\n{PERSON} {asked}\n{ROBOT} {said}" for asked, said in exchanges)


def spoken(text: str) -> str:
    return normalise(text)


def ask(question: str, side: str | None) -> str:
    return question.replace("{side}", side) if side is not None else question


def fill(template: str, facts: Claim, form: int, digits: bool = False) -> str:
    values = facts.as_dict()

    def render(found: re.Match[str]) -> str:
        text = phrase(found.group(1), values[found.group(1)], form, digits)
        return text[0].upper() + text[1:] if SENTENCE_START.search(template[:found.start()]) else text

    return SLOT.sub(render, template)
