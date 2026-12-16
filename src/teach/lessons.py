"""Balanced lesson rendering from simulator scenes and teacher wording, and the checker that re-derives them."""
from __future__ import annotations

import re
from collections import Counter
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from random import Random

from src.teach.bank import STARTED, Bank, answer_problem, slots_of
from src.teach.facts import CONDITIONS, INTENTS, Claim, derive, eligible
from src.teach.forms import directions, headings, lengths, movements, sides
from src.teach.records import (Exchange, Json, exchange_from, exchange_record, integer, items, mapping, scene_from,
                                scene_record, text)
from src.teach.scene import Layout, Observation, layout, observe
from src.teach.stream import ROW, Packed, pack
from src.teach.transcript import ROBOT, ask, fill, lesson, parse_state, spoken, state_line

FORMS = 12
SLOT_BLANK = re.compile(r"\{\w+\}")


@dataclass(frozen=True)
class Lesson:
    ident: str
    observation: Observation
    line: str
    exchanges: tuple[Exchange, ...]

    @property
    def text(self) -> str:
        return lesson(self.line, [(exchange.question, exchange.answer) for exchange in self.exchanges])


@dataclass(frozen=True)
class Plan:
    multi_share: float = .4
    spoken_share: float = .3


def templates_for(bank: Bank, value: Claim) -> list[str]:
    known = set(value.as_dict())
    return [template for template in bank.answers[value.intent][value.condition] if set(slots_of(template)) <= known]


def exchange(observation: Observation, bank: Bank, intent: str, side: str | None, rng: Random,
             plan: Plan) -> Exchange:
    value = derive(observation.state, observation.checks, intent, side)
    if value is None:
        raise ValueError(f"{intent} does not apply to {observation.scene.ident}")
    source = rng.choice(bank.questions[intent])
    asked = ask(source, side)
    talk = rng.random() < plan.spoken_share
    template = rng.choice(templates_for(bank, value))
    form = rng.randrange(FORMS)
    return Exchange(intent, value.condition, side, source, spoken(asked) if talk else asked, talk, template, form, value,
                    fill(template, value, form))


class Balancer:
    def __init__(self, pool: list[Observation], rng: Random):
        self.pool = pool
        self.rng = rng
        self.options: dict[tuple[str, str], list[tuple[int, str | None]]] = {}
        self.choices: list[list[tuple[str, str, str | None]]] = []
        for index, observation in enumerate(pool):
            found = eligible(observation.state, observation.checks)
            self.choices.append(found)
            for intent, condition, side in found:
                self.options.setdefault((intent, condition), []).append((index, side))
        self.intents: Counter[str] = Counter()
        self.pairs: Counter[tuple[str, str]] = Counter()
        self.scenes: Counter[int] = Counter()

    def reachable(self, intent: str) -> list[str]:
        return [condition for condition in CONDITIONS[intent] if self.options.get((intent, condition))]

    def primary(self) -> tuple[int, str, str | None]:
        usable = [intent for intent in INTENTS if self.reachable(intent)]
        fewest = min(self.intents[intent] for intent in usable)
        intent = self.rng.choice([name for name in usable if self.intents[name] == fewest])
        conditions = self.reachable(intent)
        low = min(self.pairs[(intent, condition)] for condition in conditions)
        condition = self.rng.choice([c for c in conditions if self.pairs[(intent, c)] == low])
        candidates = self.rng.sample(self.options[(intent, condition)], min(6, len(self.options[(intent, condition)])))
        index, side = min(candidates, key=lambda option: self.scenes[option[0]])
        return index, intent, side

    def lagging(self, intent: str, condition: str) -> bool:
        return self.pairs[(intent, condition)] <= min(self.pairs[(intent, c)] for c in self.reachable(intent))

    def follow(self, index: int, used: set[str]) -> tuple[str, str | None] | None:
        open_choices = [choice for choice in self.choices[index]
                        if choice[0] not in used and self.lagging(choice[0], choice[1])]
        if not open_choices:
            return None
        intent, _, side = min(open_choices, key=lambda c: (self.intents[c[0]], self.pairs[(c[0], c[1])], self.rng.random()))
        return intent, side

    def count(self, index: int, value: Exchange) -> None:
        self.intents[value.intent] += 1
        self.pairs[(value.intent, value.condition)] += 1
        self.scenes[index] += 1

    def uncount(self, value: Exchange) -> None:
        self.intents[value.intent] -= 1
        self.pairs[(value.intent, value.condition)] -= 1


def lessons(pool: list[Observation], bank: Bank, rng: Random, plan: Plan, prefix: str = "L",
            balance: Balancer | None = None) -> Iterator[Lesson]:
    balance = balance or Balancer(pool, rng)
    number = 0
    while True:
        index, intent, side = balance.primary()
        observation = pool[index]
        first = exchange(observation, bank, intent, side, rng, plan)
        balance.count(index, first)
        talk = [first]
        extra = rng.choice((1, 2)) if rng.random() < plan.multi_share else 0
        for _ in range(extra):
            nxt = balance.follow(index, {value.intent for value in talk})
            if nxt is None:
                break
            value = exchange(observation, bank, nxt[0], nxt[1], rng, plan)
            balance.count(index, value)
            talk.append(value)
        number += 1
        yield Lesson(f"{prefix}{number:05d}", observation, state_line(observation.state), tuple(talk))


def complete(value: Lesson, kept: str) -> list[Exchange]:
    return [item for item in value.exchanges if f"{ROBOT} {item.answer}" in kept]


def packed_lessons(pool: list[Observation], bank: Bank, rng: Random, plan: Plan, encode: Callable[[str], list[int]],
                   decode: Callable[[list[int]], str], made: dict[str, Lesson], row: int = ROW) -> Iterator[Packed]:
    balance = Balancer(pool, rng)

    def encoded() -> Iterator[tuple[str, list[int]]]:
        for value in lessons(pool, bank, rng, plan, balance=balance):
            made[value.ident] = value
            yield value.ident, encode(value.text)

    for packed in pack(encoded(), row):
        for piece in packed.pieces:
            if not piece.whole:
                value = made[piece.lesson]
                kept = complete(value, decode(encode(value.text)[:piece.tokens]))
                for item in value.exchanges:
                    if item not in kept:
                        balance.uncount(item)
        yield packed


def lesson_record(value: Lesson, tokens: int) -> Json:
    return {"id": value.ident, "scene": scene_record(value.observation.scene), "state": value.line,
            "exchanges": [exchange_record(item) for item in value.exchanges], "text": value.text, "tokens": tokens}


def lesson_from(data: Json, world: Layout | None = None) -> Lesson:
    scene = scene_from(mapping(data, "scene"))
    observation = observe(scene, world)
    value = Lesson(text(data, "id"), observation, text(data, "state"),
                   tuple(exchange_from(item) for item in items(data, "exchanges")))
    integer(data, "tokens")
    if value.text != text(data, "text"):
        raise ValueError(f"{value.ident}: stored text does not match its parts")
    return value


def leftover(found: list[str], background: list[str]) -> list[str]:
    rest = list(found)
    for item in background:
        if item in rest:
            rest.remove(item)
    return rest


def reread(answer: str, template: str, value: Claim) -> list[str]:
    facts = value.as_dict()
    used = slots_of(template)
    plain = SLOT_BLANK.sub(" | ", template)
    problems = []
    expected_lengths = sorted(v for slot in used if slot in ("distance", "dock_distance")
                              for v in [facts[slot]] if isinstance(v, int))
    if sorted(leftover([str(v) for v in lengths(answer)], [str(v) for v in lengths(plain)])) != sorted(
            str(v) for v in expected_lengths):
        problems.append(f"lengths in {answer!r} do not match {expected_lengths}")
    for slots, reader in ((("direction", "open_direction"), directions), (("dock_direction",), headings),
                          (("move",), movements)):
        expected = sorted(str(facts[slot]) for slot in used if slot in slots)
        found = sorted(leftover(reader(answer), reader(plain)))
        if expected and found != expected:
            problems.append(f"{slots[0]} in {answer!r} reads {found}, expected {expected}")
    expected_sides = sorted(str(facts[slot]) for slot in used if slot in ("side", "wider_side"))
    if expected_sides and sorted(leftover(sides(answer), sides(plain))) != expected_sides:
        problems.append(f"side in {answer!r} does not match {expected_sides}")
    return problems


def check(value: Lesson, bank: Bank | None, seeds: range) -> list[str]:
    scene = value.observation.scene
    problems = []
    if scene.seed not in seeds:
        problems.append(f"{value.ident}: seed {scene.seed} outside {seeds}")
    if value.line != state_line(value.observation.state) or parse_state(value.line) != value.observation.state:
        problems.append(f"{value.ident}: state line differs from the simulator")
    state = parse_state(value.line) if not problems else value.observation.state
    for number, item in enumerate(value.exchanges):
        where = f"{value.ident}#{number}"
        truth = derive(state, value.observation.checks, item.intent, item.side)
        if truth is None:
            problems.append(f"{where}: {item.intent} does not apply to this scene")
            continue
        if truth != item.facts or truth.condition != item.condition:
            problems.append(f"{where}: recorded facts {item.facts} differ from the scene {truth}")
        if bank is not None:
            if item.template not in bank.answers.get(item.intent, {}).get(item.condition, []):
                problems.append(f"{where}: template is not in the bank")
            if item.bank_question not in bank.questions.get(item.intent, []):
                problems.append(f"{where}: question is not in the bank")
        asked = ask(item.bank_question, item.side)
        if item.question != (spoken(asked) if item.spoken else asked):
            problems.append(f"{where}: question text differs from its source")
        if fill(item.template, truth, item.form) != item.answer:
            problems.append(f"{where}: answer differs from the template filled with the scene's facts")
        problems.extend(f"{where}: {problem}" for problem in reread(item.answer, item.template, truth))
        reason = answer_problem(item.intent, item.condition, item.template)
        if reason is not None or (item.intent == "go_dock" and STARTED.search(item.answer)):
            problems.append(f"{where}: unsafe or malformed answer ({reason or 'claims to have started moving'})")
    return problems
