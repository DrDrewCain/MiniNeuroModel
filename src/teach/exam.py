"""A fixed forced-choice exam over held-out scenes and wording, scored by the model's own likelihood."""
from __future__ import annotations

import re
from collections import Counter
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from random import Random

import torch

from src.teach.bank import STARTED, Bank, slots_of
from src.teach.facts import CONDITIONS, EVEN, INTENTS, STATE_FREE, Claim, Fact, claim, derive, eligible
from src.teach.forms import directions, headings, lengths, movements, sides
from src.teach.records import (Exchange, Json, exchange_from, exchange_record, facts_from, facts_record, integer, items,
                               mapping, scene_from, scene_record, text)
from src.teach.scene import BEARINGS, HALF, MOVES, SECTORS, STATUSES, Observation, clear, observe
from src.teach.transcript import ask, fill, prompt, spoken, state_line

SECTOR_LEVELS = (HALF, 2, 4, 6, 8, 10)
DOCK_LEVELS = (HALF,) + tuple(range(2, 26, 2))
NEAR_DOCK = (HALF, 2, 4)
FORMS = 12
STILL_WORDS = re.compile(r"\b(not moved|haven't moved|have not moved|not done any|haven't done any|stayed put|"
                         r"sitting still|not gone anywhere|haven't gone)\b")
DOCKED_WORDS = re.compile(r"\b(docked|on (the|my) dock|at (the|my) (dock|charger)|home base|under me|on it)\b")
STATUS_WORDS = {
    "idle": re.compile(r"\b(idle|waiting|not moving|sitting still|standing still)\b"),
    "driving": re.compile(r"\b(driving|moving along|on the move|on my way|rolling)\b"),
    "docked": DOCKED_WORDS,
    "blocked": re.compile(r"\b(blocked|stuck|in (the|my) way|held up)\b"),
}
YES = re.compile(r"^\W*yes\b")
NO = re.compile(r"^\W*(no|not)\b")
Logits = Callable[[torch.Tensor], torch.Tensor]
Step = Callable[[torch.Tensor], torch.Tensor]


@dataclass(frozen=True)
class Candidate:
    facts: Claim
    template: str
    changed: str
    text: str


@dataclass(frozen=True)
class Item:
    ident: str
    observation: Observation
    line: str
    asked: Exchange
    candidates: tuple[Candidate, ...]
    answer: int

    @property
    def prompt(self) -> str:
        return prompt(self.line, self.asked.question)

    @property
    def blank_prompt(self) -> str:
        return prompt("", self.asked.question)


def others(values: Sequence[Fact], truth: Fact, count: int, rng: Random) -> list[Fact]:
    pool = [value for value in values if value != truth]
    return rng.sample(pool, min(count, len(pool)))


def with_fact(value: Claim, name: str, new: Fact) -> Claim:
    facts = value.as_dict()
    facts[name] = new
    return claim(value.intent, value.condition, **facts)


def sector(value: Claim, distance: int) -> Claim:
    facts = value.as_dict()
    facts["distance"] = distance
    return claim(value.intent, "clear" if clear(distance) else "blocked", **facts)


def dock_claim(intent: str, distance: int, bearing: str) -> Claim:
    if intent == "dock_distance":
        return claim(intent, "away", dock_distance=distance)
    return claim(intent, "plan" if intent == "go_dock" else "away", dock_distance=distance, dock_direction=bearing)


def alternatives(truth: Claim, rng: Random) -> list[Claim]:
    facts = truth.as_dict()
    intent = truth.intent
    if intent in ("nearest", "most_open"):
        key = "direction" if intent == "nearest" else "open_direction"
        return [with_fact(truth, key, v) for v in others(SECTORS, facts[key], 2, rng)] + [
            with_fact(truth, "distance", v) for v in others(SECTOR_LEVELS, facts["distance"], 1, rng)]
    if intent in ("ahead", "behind", "side_clear"):
        wanted = truth.condition == "clear"
        same = [v for v in SECTOR_LEVELS if clear(v) == wanted and v != facts["distance"]]
        opposite = [v for v in SECTOR_LEVELS if clear(v) != wanted]
        return [sector(truth, v) for v in rng.sample(same, 1) + rng.sample(opposite, 2)]
    if intent == "compare_sides":
        return [claim(intent, "same" if side == EVEN else "differ", wider_side=side)
                for side in ("left", "right", EVEN) if side != facts["wider_side"]]
    if intent in ("dock_where", "dock_distance", "go_dock"):
        if truth.condition == "docked":
            return [dock_claim(intent, d, b) for d, b in zip(NEAR_DOCK, rng.sample(BEARINGS, 3))]
        distance = facts["dock_distance"]
        docked = [claim(intent, "docked", dock_distance=0)]
        if intent == "dock_distance":
            return docked + [with_fact(truth, "dock_distance", v) for v in others(DOCK_LEVELS, distance, 2, rng)]
        return docked + [with_fact(truth, "dock_direction", v) for v in others(BEARINGS, facts["dock_direction"], 1, rng)] + [
            with_fact(truth, "dock_distance", v) for v in others(DOCK_LEVELS, distance, 1, rng)]
    if intent == "dock_direct":
        dock = facts["dock_distance"]
        if not isinstance(dock, int):
            raise ValueError("Dock distance must be a level")
        short = [v for v in SECTOR_LEVELS if v < dock] or [HALF]
        options = {
            "yes": claim(intent, "yes", dock_direction="ahead", path="clear", dock_distance=dock),
            "blocked": claim(intent, "blocked", dock_direction="ahead", path="blocked", distance=rng.choice(short),
                             dock_distance=dock),
            "not_ahead": claim(intent, "not_ahead", dock_direction=rng.choice(BEARINGS[1:]), dock_distance=dock),
        }
        return [options[name] for name in CONDITIONS[intent] if name != truth.condition]
    if intent == "last_move":
        if truth.condition == "still":
            return [claim(intent, "moved", move=m) for m in rng.sample(MOVES, 3)]
        return [claim(intent, "still", move="none")] + [claim(intent, "moved", move=m)
                                                        for m in others(MOVES, facts["move"], 2, rng)]
    if intent == "status":
        known: dict[str, Fact] = {"dock_distance": facts["dock_distance"]} if "dock_distance" in facts else {}
        return [claim(intent, s, status=s, **(known if s in ("idle", "driving") else {}))
                for s in STATUSES if s != truth.condition]
    if intent in STATE_FREE:
        return [claim(other, "default", topic=other) for other in STATE_FREE if other != intent]
    raise ValueError(f"No alternatives for {intent}")


def changed_facts(truth: Claim, other: Claim) -> set[str]:
    left, right = truth.as_dict(), other.as_dict()
    return {key for key in left.keys() & right.keys() if left[key] != right[key]}


def closest(bank: Bank, value: Claim, template: str) -> str:
    known = set(value.as_dict())
    options = [t for t in bank.answers[value.intent][value.condition] if set(slots_of(t)) <= known]
    if not options:
        raise ValueError(f"No exam template fits {value}")
    return min(options, key=lambda t: (abs(len(t) - len(template)), options.index(t)))


def candidates(truth: Claim, template: str, form: int, bank: Bank, rng: Random) -> list[Candidate]:
    for _ in range(32):
        result = [Candidate(truth, template, "", fill(template, truth, form))]
        for value in alternatives(truth, rng):
            same = (value.intent, value.condition) == (truth.intent, truth.condition)
            chosen = template if same and set(slots_of(template)) <= set(value.as_dict()) else closest(bank, value,
                                                                                                         template)
            changed = ",".join(sorted(changed_facts(truth, value)))
            result.append(Candidate(value, chosen, changed, fill(chosen, value, form)))
        if len({c.text for c in result}) == len(result):
            return result
    raise ValueError(f"Could not render distinct candidates for {truth}")


def stratum(value: Claim) -> str:
    facts = value.as_dict()
    keys = {"nearest": "direction", "most_open": "open_direction", "ahead": "distance", "behind": "distance",
            "side_clear": "distance", "compare_sides": "wider_side", "dock_where": "dock_direction",
            "dock_distance": "dock_distance", "dock_direct": "dock_direction", "last_move": "move",
            "go_dock": "dock_direction"}
    key = keys.get(value.intent)
    extra = str(facts.get("side", ""))
    return f"{extra}{facts.get(key, '')}" if key else extra


def quotas(per_intent: int, conditions: Sequence[str]) -> dict[str, int]:
    base, rest = divmod(per_intent, len(conditions))
    return {condition: base + (1 if i < rest else 0) for i, condition in enumerate(conditions)}


def build(pool: list[Observation], bank: Bank, rng: Random, per_intent: int = 48, spoken_share: float = .3,
          reuse: int = 2) -> tuple[list[Item], dict[str, int]]:
    options: dict[tuple[str, str], dict[str, list[tuple[int, str | None]]]] = {}
    for index, observation in enumerate(pool):
        for intent, condition, side in eligible(observation.state, observation.checks):
            value = derive(observation.state, observation.checks, intent, side)
            if value is not None:
                options.setdefault((intent, condition), {}).setdefault(stratum(value), []).append((index, side))
    used: Counter[int] = Counter()
    chosen: list[tuple[int, str, str | None]] = []
    shortfall: dict[str, int] = {}
    for intent in INTENTS:
        reachable = [c for c in CONDITIONS[intent] if options.get((intent, c))]
        if not reachable:
            shortfall[f"{intent}/*"] = per_intent
            continue
        for condition, need in quotas(per_intent, reachable).items():
            strata = options[(intent, condition)]
            keys = sorted(strata)
            for k in keys:
                rng.shuffle(strata[k])
            picked = 0
            turn = 0
            while picked < need and any(strata[k] for k in keys):
                key = keys[turn % len(keys)]
                turn += 1
                while strata[key] and used[strata[key][-1][0]] >= reuse:
                    strata[key].pop()
                if not strata[key]:
                    continue
                index, side = strata[key].pop()
                used[index] += 1
                chosen.append((index, intent, side))
                picked += 1
            if picked < need:
                shortfall[f"{intent}/{condition}"] = need - picked
    result = []
    for number, (index, intent, side) in enumerate(chosen):
        observation = pool[index]
        truth = derive(observation.state, observation.checks, intent, side)
        if truth is None:
            raise ValueError("Eligibility changed while building the exam")
        source = rng.choice(bank.questions[intent])
        asked = ask(source, side)
        talk = rng.random() < spoken_share
        known = set(truth.as_dict())
        template = rng.choice([t for t in bank.answers[intent][truth.condition] if set(slots_of(t)) <= known])
        form = rng.randrange(FORMS)
        options_list = candidates(truth, template, form, bank, rng)
        order = list(range(len(options_list)))
        rng.shuffle(order)
        shuffled = tuple(options_list[i] for i in order)
        exchange = Exchange(intent, truth.condition, side, source, spoken(asked) if talk else asked, talk, template,
                            form, truth, options_list[0].text)
        result.append(Item(f"E{number:04d}", observation, state_line(observation.state), exchange, shuffled,
                           order.index(0)))
    return result, shortfall


def candidate_record(value: Candidate) -> Json:
    return {"claim": facts_record(value.facts), "template": value.template, "changed": value.changed,
            "text": value.text}


def item_record(value: Item) -> Json:
    return {"id": value.ident, "scene": scene_record(value.observation.scene), "state": value.line,
            "asked": exchange_record(value.asked), "prompt": value.prompt, "blank_prompt": value.blank_prompt,
            "candidates": [candidate_record(c) for c in value.candidates], "answer": value.answer}


def item_from(data: Json) -> Item:
    observation = observe(scene_from(mapping(data, "scene")))
    found = tuple(Candidate(facts_from(mapping(c, "claim")), text(c, "template"), text(c, "changed"), text(c, "text"))
                  for c in items(data, "candidates"))
    value = Item(text(data, "id"), observation, text(data, "state"), exchange_from(mapping(data, "asked")), found,
                 integer(data, "answer"))
    if value.prompt != text(data, "prompt") or value.blank_prompt != text(data, "blank_prompt"):
        raise ValueError(f"{value.ident}: stored prompts do not match")
    return value


def verify(value: Item) -> list[str]:
    problems = []
    truth = derive(value.observation.state, value.observation.checks, value.asked.intent, value.asked.side)
    if value.line != state_line(value.observation.state):
        problems.append(f"{value.ident}: state line differs from the simulator")
    if truth is None or truth != value.candidates[value.answer].facts:
        problems.append(f"{value.ident}: the marked answer is not the scene's truth")
    if len({c.text for c in value.candidates}) != len(value.candidates):
        problems.append(f"{value.ident}: candidates repeat")
    for number, candidate in enumerate(value.candidates):
        if number == value.answer:
            continue
        if truth is not None and (candidate.facts == truth or len(changed_facts(truth, candidate.facts)) != 1):
            problems.append(f"{value.ident}: candidate {number} does not change exactly one fact")
        if fill(candidate.template, candidate.facts, value.asked.form) != candidate.text:
            problems.append(f"{value.ident}: candidate {number} text does not match its template")
    return problems


def candidate_ids(encode: Callable[[str], list[int]], before: str, option: str, eos: int) -> tuple[list[int], list[int]]:
    head = encode(before)
    tail = encode(" " + option)
    if encode(before + " " + option) != head + tail:
        raise ValueError(f"Tokenisation of the candidate depends on the prompt: {option!r}")
    return head, tail + [eos]


def sequence_scores(logits: Logits, pairs: list[tuple[list[int], list[int]]], batch: int = 16) -> list[float]:
    scores: list[float] = []
    for start in range(0, len(pairs), batch):
        chunk = pairs[start:start + batch]
        width = max(len(head) + len(tail) for head, tail in chunk) - 1
        inputs = torch.zeros(len(chunk), width, dtype=torch.long)
        targets = torch.zeros(len(chunk), width, dtype=torch.long)
        mask = torch.zeros(len(chunk), width, dtype=torch.bool)
        for row, (head, tail) in enumerate(chunk):
            joined = head + tail
            inputs[row, :len(joined) - 1] = torch.tensor(joined[:-1])
            targets[row, :len(joined) - 1] = torch.tensor(joined[1:])
            mask[row, len(head) - 1:len(joined) - 1] = True
        with torch.no_grad():
            logprobs = torch.log_softmax(logits(inputs).float(), dim=-1)
        picked = logprobs.gather(-1, targets.unsqueeze(-1)).squeeze(-1)
        scores.extend((picked * mask).sum(-1).tolist())
    return scores


def choose(logits: Logits, encode: Callable[[str], list[int]], eos: int, exam: list[Item], blank: bool,
           batch: int = 16) -> list[list[float]]:
    pairs: list[tuple[list[int], list[int]]] = []
    for item in exam:
        before = item.blank_prompt if blank else item.prompt
        pairs.extend(candidate_ids(encode, before, c.text, eos) for c in item.candidates)
    flat = sequence_scores(logits, pairs, batch)
    result = []
    offset = 0
    for item in exam:
        result.append(flat[offset:offset + len(item.candidates)])
        offset += len(item.candidates)
    return result


def picked(item: Item, scores: list[float]) -> bool:
    return max(range(len(scores)), key=scores.__getitem__) == item.answer


def constant_floor(exam: Sequence[Item]) -> float:
    kinds = {(option.facts.intent, option.facts.condition) for item in exam for option in item.candidates}

    def expected(kind: tuple[str, str]) -> float:
        total = 0.
        for item in exam:
            matching = [index for index, option in enumerate(item.candidates)
                        if (option.facts.intent, option.facts.condition) == kind]
            pool = matching or list(range(len(item.candidates)))
            total += (item.answer in pool) / len(pool)
        return total / len(exam)

    return max((expected(kind) for kind in kinds), default=0.)


@dataclass(frozen=True)
class Tally:
    items: int
    hits: int
    chance: float
    floor: float

    def as_dict(self) -> dict[str, float | int]:
        return {"items": self.items, "accuracy": self.hits / max(1, self.items), "chance": self.chance,
                "constant_floor": self.floor}


def tally(chosen: list[tuple[Item, list[float]]]) -> Tally:
    items = [item for item, _ in chosen]
    return Tally(len(chosen), sum(picked(item, s) for item, s in chosen),
                 sum(1 / len(item.candidates) for item in items) / max(1, len(items)), constant_floor(items))


def pooled(parts: Sequence[Tally]) -> Tally:
    count = sum(part.items for part in parts)
    return Tally(count, sum(part.hits for part in parts),
                 sum(part.chance * part.items for part in parts) / max(1, count),
                 sum(part.floor * part.items for part in parts) / max(1, count))


def grouped(exam: list[Item], scores: list[list[float]]) -> dict[str, list[tuple[Item, list[float]]]]:
    groups: dict[str, list[tuple[Item, list[float]]]] = {}
    for intent in INTENTS:
        chosen = [(item, s) for item, s in zip(exam, scores, strict=True) if item.asked.intent == intent]
        if chosen:
            groups[intent] = chosen
    return groups


def accuracy(exam: list[Item], scores: list[list[float]]) -> dict[str, object]:
    by_intent: dict[str, dict[str, object]] = {}
    tallies: dict[str, Tally] = {}
    for intent, chosen in grouped(exam, scores).items():
        tallies[intent] = tally(chosen)
        conditions: dict[str, dict[str, float | int]] = {}
        for condition in CONDITIONS[intent]:
            subset = [(item, s) for item, s in chosen if item.asked.condition == condition]
            if subset:
                conditions[condition] = {"items": len(subset),
                                         "accuracy": sum(picked(item, s) for item, s in subset) / len(subset)}
        by_intent[intent] = {**tallies[intent].as_dict(), "candidates": sorted({len(i.candidates) for i, _ in chosen}),
                             "by_condition": conditions}
    return {"by_intent": by_intent, "overall": pooled(list(tallies.values())).as_dict(),
            "state_dependent": pooled([t for n, t in tallies.items() if n not in STATE_FREE]).as_dict(),
            "state_free": pooled([t for n, t in tallies.items() if n in STATE_FREE]).as_dict()}


def contrast(exam: list[Item], with_state: list[list[float]], blanked: list[list[float]]) -> dict[str, object]:
    table: dict[str, object] = {}
    seen: dict[str, Tally] = {}
    blind: dict[str, Tally] = {}

    def row(present: Tally, absent: Tally) -> dict[str, float | int]:
        shown, hidden = present.as_dict(), absent.as_dict()
        return {**shown, "blanked": hidden["accuracy"], "gain": shown["accuracy"] - hidden["accuracy"]}

    blank_groups = grouped(exam, blanked)
    for intent, chosen in grouped(exam, with_state).items():
        seen[intent], blind[intent] = tally(chosen), tally(blank_groups[intent])
        conditions: dict[str, dict[str, float | int]] = {}
        for condition in CONDITIONS[intent]:
            present = [(item, s) for item, s in chosen if item.asked.condition == condition]
            absent = [(item, s) for item, s in blank_groups[intent] if item.asked.condition == condition]
            if present:
                conditions[condition] = {"items": len(present),
                                         "accuracy": sum(picked(i, s) for i, s in present) / len(present),
                                         "blanked": sum(picked(i, s) for i, s in absent) / len(absent)}
        table[intent] = {**row(seen[intent], blind[intent]), "by_condition": conditions}
    for name, keep in (("state_dependent", lambda n: n not in STATE_FREE), ("state_free", lambda n: n in STATE_FREE),
                       ("overall", lambda n: True)):
        names = [n for n in seen if keep(n)]
        table[name] = row(pooled([seen[n] for n in names]), pooled([blind[n] for n in names]))
    return table


def expected_checks(truth: Claim) -> dict[str, Fact]:
    facts = truth.as_dict()
    names = {
        ("nearest", "near"): ("distance", "direction"), ("most_open", "default"): ("distance", "open_direction"),
        ("ahead", "clear"): ("distance",), ("ahead", "blocked"): ("distance",),
        ("behind", "clear"): ("distance",), ("behind", "blocked"): ("distance",),
        ("side_clear", "clear"): ("distance",), ("side_clear", "blocked"): ("distance",),
        ("dock_where", "away"): ("dock_distance", "dock_direction"), ("dock_distance", "away"): ("dock_distance",),
        ("go_dock", "plan"): ("dock_distance", "dock_direction"), ("dock_direct", "blocked"): ("distance", "no"),
        ("dock_direct", "not_ahead"): ("dock_direction", "no"), ("dock_direct", "yes"): ("yes",),
        ("compare_sides", "differ"): ("wider_side",), ("last_move", "moved"): ("move",),
    }.get((truth.intent, truth.condition), ())
    result = {name: facts[name] for name in names if name in facts}
    for name in names:
        if name in ("yes", "no"):
            result[name] = name
    if truth.condition in ("docked", "still") or truth.intent == "status" or truth.condition == "same":
        result["words"] = truth.condition if truth.intent != "status" else str(facts["status"])
    return result


def read_reply(reply: str, name: str) -> list[str]:
    lowered = reply.lower()
    if name in ("distance", "dock_distance"):
        return [str(v) for v in lengths(lowered)]
    if name in ("direction", "open_direction"):
        return directions(lowered)
    if name == "dock_direction":
        return headings(lowered)
    if name == "move":
        return movements(lowered)
    if name in ("wider_side",):
        found = sides(lowered)
        return found if len(set(found)) == 1 else []
    if name == "yes":
        return ["yes"] if YES.search(lowered) else ["no"] if NO.search(lowered) else []
    if name == "no":
        return ["no"] if NO.search(lowered) else ["yes"] if YES.search(lowered) else []
    raise ValueError(name)


def judge(truth: Claim, reply: str) -> dict[str, object]:
    checks = expected_checks(truth)
    verdicts: dict[str, str] = {}
    lowered = reply.lower()
    for name, value in checks.items():
        if name == "words":
            pattern = {"docked": DOCKED_WORDS, "still": STILL_WORDS,
                       "same": re.compile(r"\b(same|equal|equally|neither|no real difference)\b")}.get(str(value))
            pattern = STATUS_WORDS.get(str(value), pattern)
            verdicts[name] = "correct" if pattern is not None and pattern.search(lowered) else "missing"
            continue
        found = read_reply(reply, name)
        verdicts[name] = "missing" if not found else "correct" if found[0] == str(value) else "wrong"
    if not verdicts:
        overall = "not_applicable"
    elif "wrong" in verdicts.values():
        overall = "wrong"
    elif all(v == "correct" for v in verdicts.values()):
        overall = "correct"
    else:
        overall = "missing"
    return {"verdict": overall, "facts": verdicts, "claims_motion": bool(STARTED.search(reply))}


def greedy(step: Step, ids: list[int], stop: set[int], limit: int) -> list[int]:
    produced: list[int] = []
    logits = step(torch.tensor([ids]))
    for _ in range(limit):
        token = int(logits[0, -1].argmax())
        if token in stop:
            break
        produced.append(token)
        logits = step(torch.tensor([[token]]))
    return produced


def generation_report(results: list[tuple[Item, str, dict[str, object]]]) -> dict[str, object]:
    by_intent: dict[str, Counter[str]] = {}
    for item, _, verdict in results:
        by_intent.setdefault(item.asked.intent, Counter())[str(verdict["verdict"])] += 1
    applicable = [verdict for _, _, verdict in results if verdict["verdict"] != "not_applicable"]
    total = max(1, len(applicable))
    return {"items": len(results), "checked": len(applicable),
            "correct": sum(v["verdict"] == "correct" for v in applicable) / total,
            "wrong": sum(v["verdict"] == "wrong" for v in applicable) / total,
            "missing": sum(v["verdict"] == "missing" for v in applicable) / total,
            "go_dock_motion_claims": sum(bool(v["claims_motion"]) for i, _, v in results if i.asked.intent == "go_dock"),
            "by_intent": {k: dict(v) for k, v in by_intent.items()},
            "samples": [{"id": item.ident, "intent": item.asked.intent, "condition": item.asked.condition,
                         "state": item.line, "question": item.asked.question, "reply": reply, **verdict}
                        for item, reply, verdict in results]}
