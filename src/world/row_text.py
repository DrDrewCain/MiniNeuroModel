from __future__ import annotations

FACTS = ("stage", "speed", "pace", "crossing_m", "crossing_open", "free_0", "people_near", "cars_near", "n0_kind", "n0_f", "n0_s")
STAGE_WORDS = ("free", "to pickup", "at pickup", "to drop", "at drop", "charging", "on an errand", "going home", "stuck")
KIND_WORDS = {1: "person", 2: "car", 3: "machine"}
NO_CROSSING_M = 99.0


def tenth(value: float) -> str:
    return f"{round(value, 1):g}"


def whole(value: float) -> str:
    return str(round(value))


def crossing_words(facts: dict[str, float]) -> str:
    if facts["crossing_m"] >= NO_CROSSING_M:
        return "No crossing."
    return f"Crossing {whole(facts['crossing_m'])} m, {'open' if facts['crossing_open'] > 0.5 else 'closed'}."


def nearest_words(facts: dict[str, float]) -> str:
    kind = KIND_WORDS.get(round(facts["n0_kind"]))
    if kind is None:
        return "Nobody near."
    return f"Nearest {kind} {tenth(facts['n0_f'])} ahead, side {tenth(facts['n0_s'])}."


def moment_text(facts: dict[str, float]) -> str:
    parts = [f"Rover {STAGE_WORDS[round(facts['stage'])]}.", f"Speed {tenth(facts['speed'])}, pace {tenth(facts['pace'])}.", crossing_words(facts),
             f"Free {whole(facts['free_0'])} m ahead.", f"People {whole(facts['people_near'])}, cars {whole(facts['cars_near'])}.", nearest_words(facts)]
    return " ".join(parts)
