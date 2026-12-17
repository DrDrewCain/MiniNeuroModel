"""Append-only daily JSON-line files for MiniMac's decisions and their outcomes, and a reader that joins them."""
from __future__ import annotations

import argparse
import json
import os
import re
import threading
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from datetime import date, timedelta
from pathlib import Path

FORMAT = "minimac-thought"
VERSION = 1
OUTCOME_VERSION = 2
ANSWERS = ("expected", "no lessons yet", "none")
DECIDERS = ("minimac", "planner")
PLANNER_REASONS = ("not earned yet", "out of time", "model not ready")
UNTAUGHT_REASONS = (
    "not delivered",
    "not the first offer",
    "placed by hand",
    "fleet stopped",
    "not measured",
    "not read",
    "called off",
    "given back",
    "lesson not kept",
    "waited for wind or charge",
    "waited for the planner",
)
RULES = ("typed weights", "soonest", "frugal", "ground first", "expected frugal")
RULED_OUT = ("payload", "parcel", "route", "charge", "wind")
UNROUTED = ("payload", "parcel", "route")
TEXT_UNITS = 2000
LABEL_UNITS = 64
PLACE_NAME_UNITS = 80
MAX_STEPS = 16
MAGNITUDE = 1e12
RECORD_LIMIT = 32768
REQUEST_LIMIT = 98304
BATCH = 32
DAY_LIMIT = 64 << 20
TOTAL_LIMIT = 1 << 30
SAFE_SEED = (1 << 53) - 1
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}")
THOUGHT_ID = re.compile(r"([0-9a-f]{32}):([A-Za-z0-9][A-Za-z0-9_.-]{0,63})#([1-9][0-9]{0,5})")
MODEL = re.compile(r"[0-9a-f]{64}")
DAY_FILE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}\.jsonl")
DECISION_KEYS = frozenset(("format", "version", "type", "id", "place", "from", "to", "machine", "kind", "order", "offer",
                           "t", "text", "template", "steps", "choice", "by", "why", "rule", "busy", "unseen", "unlisted",
                           "allowed", "made"))
OUTCOME_KEYS = frozenset(("format", "version", "type", "id", "seconds", "energy", "error", "taught", "why"))
OUTCOME_KEYS_2 = OUTCOME_KEYS | {"stated"}
STATED_KEYS = frozenset(("seconds", "energy"))
SIDE_KEYS = frozenset(("by", "value", "planner", "minimac", "read", "share", "lately"))
COMPARED_KEYS = frozenset(("count", "minimac", "planner"))
STEP_KEYS = frozenset(("option", "kind", "answer", "expected", "lately", "quote", "score", "wh", "late", "ruled"))
MADE_KEYS = frozenset(("model", "lessons", "learner", "physics", "planner", "seed"))
ESTIMATE_KEYS = frozenset(("seconds", "energy"))
LATELY_KEYS = frozenset(("seconds", "energy", "count"))

Record = dict[str, object]


class StoreFull(Exception):
    pass


def record_of(value: object, keys: frozenset[str]) -> Record | None:
    if not isinstance(value, dict) or value.keys() != keys:
        return None
    return {str(key): item for key, item in value.items()}


def number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not abs(value) <= MAGNITUDE:
        return None
    return float(value)


def is_whole(value: object, low: int, high: int) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and low <= value <= high


def is_text(value: object, limit: int) -> bool:
    if not isinstance(value, str):
        return False
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return 1 <= len(value.encode("utf-16-le")) // 2 <= limit


def is_name(value: object) -> bool:
    return isinstance(value, str) and NAME.fullmatch(value) is not None


def is_estimate(value: object) -> bool:
    found = record_of(value, ESTIMATE_KEYS)
    return found is not None and all(number(item) is not None for item in found.values())


def is_lately(value: object) -> bool:
    found = record_of(value, LATELY_KEYS)
    if found is None:
        return False
    seconds, energy = number(found["seconds"]), number(found["energy"])
    measured = seconds is not None and energy is not None and seconds >= 0 and energy >= 0
    return measured and is_whole(found["count"], 1, 10**6)


def planned_problem(step: Record) -> str | None:
    quote, score, wh, late, ruled = step["quote"], step["score"], step["wh"], step["late"], step["ruled"]
    if quote is not None and not is_estimate(quote):
        return "quote"
    if score is not None and number(score) is None:
        return "score"
    if wh is not None and number(wh) is None:
        return "wh"
    if quote is not None if late is None else not isinstance(late, bool) or quote is None:
        return "late"
    if ruled is None:
        return "quote" if quote is None else "score" if score is None else None
    if ruled not in RULED_OUT:
        return "ruled"
    if score is not None:
        return "score"
    if wh is not None:
        return "wh"
    return "quote" if ruled in UNROUTED and quote is not None else None


def step_problem(value: object) -> str | None:
    step = record_of(value, STEP_KEYS)
    if step is None:
        return "keys"
    if not is_text(step["option"], LABEL_UNITS):
        return "option"
    if not is_name(step["kind"]):
        return "kind"
    if step["answer"] not in ANSWERS:
        return "answer"
    if not is_estimate(step["expected"]) if step["answer"] == "expected" else step["expected"] is not None:
        return "expected"
    if step["lately"] is not None and not is_lately(step["lately"]):
        return "lately"
    return planned_problem(step)


def made_problem(value: object) -> str | None:
    made = record_of(value, MADE_KEYS)
    if made is None:
        return "keys"
    model = made["model"]
    if not isinstance(model, str) or MODEL.fullmatch(model) is None:
        return "model"
    if not is_whole(made["lessons"], 0, 10**9):
        return "lessons"
    for key in ("learner", "physics", "planner"):
        if not is_whole(made[key], 0, 10**6):
            return key
    if made["seed"] is not None and not is_whole(made["seed"], 0, SAFE_SEED):
        return "seed"
    return None


def head_problem(record: Record, kind: str) -> str | None:
    if record["format"] != FORMAT:
        return "format"
    if not is_whole(record["version"], VERSION, OUTCOME_VERSION if kind == "outcome" else VERSION):
        return "version"
    return None if record["type"] == kind else "type"


def is_compared(value: object) -> bool:
    found = record_of(value, COMPARED_KEYS)
    if found is None:
        return False
    minimac, planner = number(found["minimac"]), number(found["planner"])
    return is_whole(found["count"], 1, 10**6) and minimac is not None and minimac >= 0 and planner is not None and planner >= 0


def side_problem(value: object) -> str | None:
    side = record_of(value, SIDE_KEYS)
    if side is None:
        return "keys"
    if side["by"] not in DECIDERS:
        return "by"
    stated, planner, share = number(side["value"]), number(side["planner"]), number(side["share"])
    if stated is None or planner is None:
        return "value"
    own = number(side["minimac"])
    if side["minimac"] is not None and own is None:
        return "minimac"
    if not isinstance(side["read"], bool):
        return "read"
    if (side["by"] == "minimac" and stated != own) if side["read"] else side["minimac"] is not None:
        return "minimac"
    if share is None or not 0 <= share <= 1:
        return "share"
    if side["by"] == "planner" and (stated != planner or share != 0):
        return "planner"
    if not side["read"] and share != 0:
        return "share"
    return None if side["lately"] is None or is_compared(side["lately"]) else "lately"


def stated_problem(value: object) -> str | None:
    if value is None:
        return None
    stated = record_of(value, STATED_KEYS)
    if stated is None:
        return "keys"
    problem = side_problem(stated["seconds"]) or side_problem(stated["energy"])
    return None if problem is None else "stated." + problem


def id_parts(value: object) -> tuple[str, str] | None:
    found = THOUGHT_ID.fullmatch(value) if isinstance(value, str) else None
    return None if found is None else (found[2], found[3])


def decision_problem(value: object) -> str | None:
    record = record_of(value, DECISION_KEYS)
    if record is None:
        return "keys"
    problem = head_problem(record, "decision")
    if problem:
        return problem
    if not is_name(record["order"]):
        return "order"
    if not is_whole(record["offer"], 1, 999999):
        return "offer"
    if id_parts(record["id"]) != (record["order"], str(record["offer"])):
        return "id"
    named: Callable[[object], bool] = lambda v: v is None or is_text(v, PLACE_NAME_UNITS)
    for key, check in (("place", lambda v: is_text(v, LABEL_UNITS)), ("from", named), ("to", named),
                       ("machine", is_name), ("kind", is_name),
                       ("t", lambda v: number(v) is not None), ("text", lambda v: v is None or is_text(v, TEXT_UNITS)),
                       ("template", lambda v: is_whole(v, 0, 10**6))):
        if not check(record[key]):
            return key
    return decision_choice_problem(record)


def decision_choice_problem(record: Record) -> str | None:
    steps = record["steps"]
    if not isinstance(steps, list) or not 1 <= len(steps) <= MAX_STEPS:
        return "steps"
    problem = next((p for p in map(step_problem, steps) if p is not None), None)
    if problem:
        return "steps." + problem
    problem = chooser_problem(record, [step for step in (record_of(v, STEP_KEYS) for v in steps) if step is not None])
    if problem:
        return problem
    problem = made_problem(record["made"])
    return None if problem is None else "made." + problem


def chooser_problem(record: Record, steps: list[Record]) -> str | None:
    options = [step["option"] for step in steps]
    if len(set(map(str, options))) != len(options):
        return "steps.option"
    if record["text"] is None and any(step["answer"] != "none" for step in steps):
        return "text"
    if not is_text(record["choice"], LABEL_UNITS):
        return "choice"
    if not any(step["option"] == record["choice"] and step["ruled"] is None for step in steps):
        return "choice"
    if record["by"] not in DECIDERS:
        return "by"
    if record["why"] is not None if record["by"] == "minimac" else record["why"] not in PLANNER_REASONS:
        return "why"
    if record["rule"] not in RULES or (record["by"] == "minimac") != (record["rule"] == "expected frugal"):
        return "rule"
    for key in ("busy", "unseen", "unlisted"):
        if not is_whole(record[key], 0, 10**6):
            return key
    if record["allowed"] is not None and number(record["allowed"]) is None:
        return "allowed"
    return None


def outcome_problem(value: object) -> str | None:
    second = isinstance(value, dict) and value.get("version") == OUTCOME_VERSION
    record = record_of(value, OUTCOME_KEYS_2 if second else OUTCOME_KEYS)
    if record is None:
        return "keys"
    problem = head_problem(record, "outcome") or (stated_problem(record["stated"]) if second else None)
    if problem:
        return problem
    if id_parts(record["id"]) is None:
        return "id"
    for key in ("seconds", "energy"):
        if record[key] is not None and number(record[key]) is None:
            return key
    if record["error"] is not None and (not is_estimate(record["error"]) or record["seconds"] is None
                                        or record["energy"] is None):
        return "error"
    if not isinstance(record["taught"], bool):
        return "taught"
    if record["why"] is not None if record["taught"] else record["why"] not in UNTAUGHT_REASONS:
        return "why"
    return None


def line_of(record: Record) -> bytes:
    text = json.dumps(record, ensure_ascii=True, allow_nan=False, sort_keys=True, separators=(",", ":"))
    return text.encode() + b"\n"


def thought_problem(value: object) -> str | None:
    kind = value.get("type") if isinstance(value, dict) else None
    problem = decision_problem(value) if kind == "decision" else outcome_problem(value) if kind == "outcome" else "type"
    if problem is None and isinstance(value, dict) and len(line_of(value)) > RECORD_LIMIT + 1:
        return "size"
    return problem


def unique_keys(pairs: list[tuple[str, object]]) -> Record:
    found: Record = {}
    for key, value in pairs:
        if key in found:
            raise ValueError("Repeated key " + key)
        found[key] = value
    return found


def refuse_constant(name: str) -> object:
    raise ValueError("Not a finite number: " + name)


def parse_json(raw: bytes) -> object:
    try:
        return json.loads(raw.decode("utf-8"), object_pairs_hook=unique_keys, parse_constant=refuse_constant)
    except (UnicodeDecodeError, RecursionError, OverflowError) as error:
        raise ValueError("Unreadable JSON") from error


def parse_batch(raw: bytes) -> list[Record]:
    payload = record_of(parse_json(raw), frozenset(("records",)))
    records = payload["records"] if payload is not None else None
    if not isinstance(records, list) or not 1 <= len(records) <= BATCH:
        raise ValueError("Expected 1 to 32 records")
    checked: list[Record] = []
    for record in records:
        problem = thought_problem(record)
        if problem is not None or not isinstance(record, dict):
            raise ValueError(f"Refused record: {problem}")
        checked.append(record)
    return checked


def key_of(record: Record) -> str:
    return f"{record['type']} {record['id']}"


def records_in(raw: bytes) -> Iterator[Record | None]:
    for chunk in raw.split(b"\n"):
        if not chunk:
            continue
        try:
            record = parse_json(chunk)
        except ValueError:
            yield None
            continue
        yield record if isinstance(record, dict) and thought_problem(record) is None else None


def day_files(directory: Path) -> list[Path]:
    try:
        names = sorted(entry.name for entry in directory.iterdir() if DAY_FILE.fullmatch(entry.name))
    except OSError:
        return []
    return [directory / name for name in names]


def file_size(path: Path) -> int:
    try:
        return path.lstat().st_size
    except FileNotFoundError:
        return 0


def ends_torn(path: Path) -> bool:
    try:
        descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    except FileNotFoundError:
        return False
    try:
        size = os.fstat(descriptor).st_size
        return size > 0 and os.pread(descriptor, 1, size - 1) != b"\n"
    finally:
        os.close(descriptor)


def append_bytes(path: Path, data: bytes) -> None:
    descriptor = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        view = memoryview(data)
        while view:
            view = view[os.write(descriptor, view):]
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


class ThoughtStore:
    def __init__(self, directory: Path, day_limit: int = DAY_LIMIT, total_limit: int = TOTAL_LIMIT,
                 today: Callable[[], date] = date.today):
        directory.mkdir(parents=True, exist_ok=True)
        self.directory = directory
        self.day_limit = day_limit
        self.total_limit = total_limit
        self.today = today
        self.lock = threading.Lock()
        self.seen: dict[str, set[str]] = {}

    def known(self, day: date) -> set[str]:
        names = [day.isoformat(), (day - timedelta(days=1)).isoformat()]
        self.seen = {name: self.seen[name] if name in self.seen else self.keys_in(name) for name in names}
        return self.seen[names[0]] | self.seen[names[1]]

    def keys_in(self, name: str) -> set[str]:
        try:
            raw = (self.directory / f"{name}.jsonl").read_bytes()
        except FileNotFoundError:
            return set()
        return {key_of(record) for record in records_in(raw) if record is not None}

    def append(self, records: list[Record]) -> tuple[int, int]:
        with self.lock:
            day = self.today()
            known = self.known(day)
            fresh: dict[str, bytes] = {}
            for record in records:
                key = key_of(record)
                if key not in known and key not in fresh:
                    fresh[key] = line_of(record)
            if fresh:
                self.write(day, b"".join(fresh.values()))
                self.seen[day.isoformat()].update(fresh)
            return len(fresh), len(records) - len(fresh)

    def write(self, day: date, data: bytes) -> None:
        path = self.directory / f"{day.isoformat()}.jsonl"
        if ends_torn(path):
            data = b"\n" + data
        used = sum(file_size(p) for p in day_files(self.directory) if p != path)
        size = file_size(path) + len(data)
        if size > self.day_limit or used + size > self.total_limit:
            raise StoreFull(f"{path.name} would pass its limit")
        append_bytes(path, data)


@dataclass
class Pair:
    decision: Record
    outcome: Record | None = None


@dataclass
class Reading:
    pairs: list[Pair] = field(default_factory=list)
    counts: dict[str, int] = field(default_factory=dict)


def read_thoughts(directory: Path) -> Reading:
    first: dict[str, Record] = {}
    counts = dict.fromkeys(("repeated", "conflicting", "unreadable"), 0)
    for path in day_files(directory):
        try:
            raw = path.read_bytes()
        except OSError:
            counts["unreadable"] += 1
            continue
        for record in records_in(raw):
            if record is None:
                counts["unreadable"] += 1
                continue
            earlier = first.setdefault(key_of(record), record)
            if earlier is not record:
                counts["repeated" if earlier == record else "conflicting"] += 1
    decisions = {str(r["id"]): r for r in first.values() if r["type"] == "decision"}
    outcomes = {str(r["id"]): r for r in first.values() if r["type"] == "outcome"}
    pairs = [Pair(record, outcomes.get(key)) for key, record in decisions.items()]
    counts.update(decisions=len(decisions), outcomes=len(outcomes), open=sum(p.outcome is None for p in pairs),
                  orphans=sum(key not in decisions for key in outcomes))
    return Reading(pairs, {key: counts[key] for key in
                           ("decisions", "outcomes", "open", "orphans", "repeated", "conflicting", "unreadable")})


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="The directory given to world_lab.py --thoughts")
    args = parser.parse_args()
    reading = read_thoughts(args.directory)
    pairs = [{"decision": pair.decision, "outcome": pair.outcome} for pair in reading.pairs]
    print(json.dumps({"counts": reading.counts, "pairs": pairs}, ensure_ascii=True, separators=(",", ":")))


if __name__ == "__main__":
    main()
