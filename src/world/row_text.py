from __future__ import annotations

from dataclasses import dataclass

FACTS = ("stage", "speed", "pace", "crossing_m", "crossing_open", "free_0", "people_near", "cars_near", "n0_kind", "n0_f", "n0_s")
STAGE_WORDS = ("free", "to pickup", "at pickup", "to drop", "at drop", "charging", "on an errand", "going home", "stuck")
KIND_WORDS = {1: "person", 2: "car", 3: "machine"}
NO_CROSSING_M = 99.0


def tenth(value: float) -> str:
    return f"{round(value, 1) + 0.0:g}"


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


@dataclass(frozen=True)
class Body:
    kind: int
    f: float
    s: float
    vf: float
    vs: float


AHEAD_M = (2, 5, 10, 20)
RAYS = 8


def body_words(body: Body) -> str:
    return f"{KIND_WORDS[body.kind].capitalize()} {tenth(body.f)} ahead, side {tenth(body.s)}, moving {tenth(body.vf)} {tenth(body.vs)}."


def long_crossing_words(now: dict[str, float]) -> str:
    if now["crossing_m"] >= NO_CROSSING_M:
        return "No crossing."
    signal = "signal" if now["crossing_signal"] > 0.5 else "no signal"
    return f"Crossing {whole(now['crossing_m'])} m, {signal}, {'open' if now['crossing_open'] > 0.5 else 'closed'}."


def frame_text(stage: int, now: dict[str, float], earlier: list[tuple[float, float]], bodies: list[Body]) -> str:
    before = ", ".join(f"{tenth(speed)} at {tenth(pace)}" for speed, pace in earlier)
    path = ", ".join(f"{whole(now[f'ahead{m}_f'])} {whole(now[f'ahead{m}_s'])}" for m in AHEAD_M)
    parts = [f"Rover {STAGE_WORDS[stage]}.", f"Speed {tenth(now['speed'])}, accel {tenth(now['accel'])}, turn {tenth(now['turn'])}, pace {tenth(now['pace'])}.",
             f"Before: {before}.", f"Charge {whole(now['charge'])}, load {tenth(now['load'])}.",
             f"Goal {whole(now['goal_f'])} ahead, {whole(now['goal_s'])} side, {whole(now['goal_left'])} left.", f"Path {path}.", long_crossing_words(now),
             "Free " + " ".join(whole(now[f"free_{k}"]) for k in range(RAYS)) + ".",
             f"People {whole(now['people_near'])}, cars {whole(now['cars_near'])}, machines {whole(now['machines_near'])}.",
             *[body_words(b) for b in bodies]]
    return " ".join(parts + ([] if bodies else ["Nobody near."]))
