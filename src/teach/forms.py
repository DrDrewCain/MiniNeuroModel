"""Verbal forms for slot values, and the parser that reads the same forms back out of free text."""
from __future__ import annotations

import re
from collections.abc import Mapping

from src.teach.scene import BEARINGS, HALF, MOVES, SECTORS, level

NUMBERS = ("zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
           "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty")
LENGTH_FORMS = 4
DIRECTIONS = {
    "ahead": ("ahead of me", "in front of me", "straight ahead"),
    "left": ("to my left", "on my left", "on my left side"),
    "right": ("to my right", "on my right", "on my right side"),
    "behind": ("behind me", "at my back", "to my rear"),
}
BEARING_FORMS = {
    "ahead": ("straight ahead", "ahead of me", "in front of me"),
    "ahead right": ("ahead and to my right", "ahead on my right", "in front of me to the right"),
    "right": ("to my right", "on my right", "off to my right"),
    "behind right": ("behind me and to my right", "behind me on the right", "behind me to the right"),
    "behind": ("behind me", "at my back", "to my rear"),
    "behind left": ("behind me and to my left", "behind me on the left", "behind me to the left"),
    "left": ("to my left", "on my left", "off to my left"),
    "ahead left": ("ahead and to my left", "ahead on my left", "in front of me to the left"),
}
MOVE_FORMS = {
    "forward": ("drove forward", "moved straight ahead", "rolled forward"),
    "curve left": ("curved gently to the left", "made a gentle curve left", "veered slightly left"),
    "curve right": ("curved gently to the right", "made a gentle curve right", "veered slightly right"),
    "sharp curve left": ("curved sharply to the left", "made a sharp curve left", "swung hard left while driving"),
    "sharp curve right": ("curved sharply to the right", "made a sharp curve right", "swung hard right while driving"),
    "turn left": ("turned left on the spot", "pivoted left", "spun left in place"),
    "turn right": ("turned right on the spot", "pivoted right", "spun right in place"),
    "sharp turn right": ("turned sharply right on the spot", "pivoted sharply right", "spun hard right in place"),
}
LENGTH_PATTERN = re.compile(
    r"\b(half a met(?:re|er)|(?:a|" + "|".join(NUMBERS[1:]) + r"|\d+(?:\.\d+)?) met(?:res?|ers?))\b")


def length(value: int, form: int, digits: bool = False) -> str:
    if value < HALF or value != HALF and value % 2:
        raise ValueError(f"Not a length level: {value}")
    choice = form % LENGTH_FORMS
    prefix = ("about ", "roughly ", "around ", "")[choice]
    if value == HALF:
        return prefix + "half a metre"
    metres = value // 2
    numeral = digits and choice == 2
    if metres == 1:
        return prefix + ("1 metre" if numeral else ("one metre", "a metre", "one metre", "one metre")[choice])
    count = str(metres) if numeral else NUMBERS[metres]
    return f"{prefix}{count} metres"


def direction(sector: str, form: int) -> str:
    options = DIRECTIONS[sector]
    return options[form % len(options)]


def heading(name: str, form: int) -> str:
    options = BEARING_FORMS[name]
    return options[form % len(options)]


def movement(name: str, form: int) -> str:
    options = MOVE_FORMS[name]
    return options[form % len(options)]


def phrase(slot: str, value: int | str, form: int, digits: bool = False) -> str:
    if slot in ("distance", "dock_distance") and isinstance(value, int):
        return length(value, form, digits)
    if slot in ("direction", "open_direction") and isinstance(value, str) and value in SECTORS:
        return direction(value, form)
    if slot == "dock_direction" and isinstance(value, str) and value in BEARINGS:
        return heading(value, form)
    if slot in ("side", "wider_side") and value in ("left", "right") and isinstance(value, str):
        return value
    if slot == "move" and isinstance(value, str) and value in MOVES:
        return movement(value, form)
    raise ValueError(f"No verbal form for {slot}={value!r}")


def spoken_length(text: str) -> int:
    words = text.lower().split()
    if words[0] == "half":
        return HALF
    if words[0] == "a":
        return 2
    if words[0] in NUMBERS:
        return 2 * NUMBERS.index(words[0])
    return level(float(words[0]))


def lengths(text: str) -> list[int]:
    return [spoken_length(match) for match in LENGTH_PATTERN.findall(text.lower())]


def matches(text: str, table: Mapping[str, tuple[str, ...]]) -> list[str]:
    lowered = " " + re.sub(r"[^a-z ]", " ", text.lower()) + " "
    lowered = re.sub(r"\s+", " ", lowered)
    phrases = sorted(((option, name) for name, options in table.items() for option in options),
                     key=lambda pair: -len(pair[0]))
    found: list[tuple[int, str]] = []
    for option, name in phrases:
        needle = f" {option} "
        start = lowered.find(needle)
        while start >= 0:
            found.append((start, name))
            lowered = lowered[:start] + " " + "#" * (len(needle) - 2) + " " + lowered[start + len(needle):]
            start = lowered.find(needle)
    return [name for _, name in sorted(found)]


def directions(text: str) -> list[str]:
    return matches(text, DIRECTIONS)


def headings(text: str) -> list[str]:
    return matches(text, BEARING_FORMS)


def movements(text: str) -> list[str]:
    return matches(text, MOVE_FORMS)


def sides(text: str) -> list[str]:
    return re.findall(r"\b(left|right)\b", text.lower())
