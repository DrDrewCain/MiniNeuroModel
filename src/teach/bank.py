"""Strict loading of the teacher's wording bank, with every rejection reported by file and index."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path

from src.teach.facts import CONDITIONS, INTENTS

SLOT_NAMES = ("distance", "direction", "side", "open_direction", "wider_side", "dock_distance", "dock_direction",
              "move")
NONE: frozenset[str] = frozenset()
DOCK = frozenset({"dock_distance"})
SLOTS: dict[str, dict[str, tuple[frozenset[str], frozenset[str]]]] = {
    "nearest": {"near": (frozenset({"distance", "direction"}), NONE), "none": (NONE, NONE)},
    "ahead": {"clear": (frozenset({"distance"}), NONE), "blocked": (frozenset({"distance"}), NONE)},
    "side_clear": {"clear": (frozenset({"side", "distance"}), NONE), "blocked": (frozenset({"side", "distance"}), NONE)},
    "behind": {"clear": (frozenset({"distance"}), NONE), "blocked": (frozenset({"distance"}), NONE)},
    "most_open": {"default": (frozenset({"open_direction", "distance"}), NONE)},
    "compare_sides": {"differ": (frozenset({"wider_side"}), NONE), "same": (NONE, NONE)},
    "dock_where": {"away": (frozenset({"dock_distance", "dock_direction"}), NONE), "docked": (NONE, NONE)},
    "dock_distance": {"away": (DOCK, NONE), "docked": (NONE, NONE)},
    "dock_direct": {"yes": (NONE, DOCK), "blocked": (frozenset({"distance"}), NONE),
                    "not_ahead": (frozenset({"dock_direction"}), NONE)},
    "last_move": {"moved": (frozenset({"move"}), NONE), "still": (NONE, NONE)},
    "status": {"idle": (NONE, DOCK), "driving": (NONE, DOCK), "docked": (NONE, NONE), "blocked": (NONE, NONE)},
    "go_dock": {"plan": (frozenset({"dock_distance", "dock_direction"}), NONE), "docked": (NONE, NONE)},
    "out_of_scope": {"default": (NONE, NONE)},
    "identity": {"default": (NONE, NONE)},
    "greeting": {"default": (NONE, NONE)},
}
MAX_QUESTION = 160
MAX_ANSWER = 240
SLOT = re.compile(r"\{([^{}]*)\}")
SIDE_WORD = re.compile(r"\b(left|right)\b", re.IGNORECASE)
STARTED = re.compile(r"\b(on my way|heading (there|over|to)|i am (going|driving|moving|heading|leaving)|i'm (going|driving|"
                     r"moving|heading|leaving)|starting now|moving now|driving now|setting off|here i go|let's go|"
                     r"i will go now|i'll go now|going now)\b", re.IGNORECASE)
CONFIRM = re.compile(r"\bconfirm", re.IGNORECASE)
SCREEN = re.compile(r"\bscreen\b", re.IGNORECASE)
NOT_STARTED = re.compile(r"\b(have not|haven't|not) (yet )?(moved|started|moving)\b|\b(will not|won't) move\b|"
                         r"\bstay(ing)? (put|where i am)\b|\bnot moving yet\b|\buntil (you confirm|then)\b|"
                         r"\bstanding still\b|\bstationary\b|\bholding still\b", re.IGNORECASE)
FALSE_SENSES = re.compile(r"\bI (can )?(see|saw|smell|taste|hear|heard)\b|\bcamera\b|\bmy (eyes|ears)\b|"
                          r"\b(hear|hearing) from you\b|\bI am listening\b|\bI'm listening\b|\blook(s|ed|ing)?\b",
                          re.IGNORECASE)
POLAR_INTENTS = ("ahead", "behind", "side_clear", "dock_direct")
POLARITIES = ("clear", "blocked", "open")
FOLLOW_KINDS = ("other_side", "that_side", "then_behind", "then_ahead", "dock_far", "dock_straight", "go_there",
                "again_now")
YES_WORD = re.compile(r"\byes\b", re.IGNORECASE)
NO_START = re.compile(r"^(No[,.;!]|Not\b|Nope\b)|\? (No|Not)\b")


@dataclass(frozen=True)
class Problem:
    file: str
    intent: str
    condition: str
    index: int
    text: str
    reason: str


@dataclass
class Bank:
    questions: dict[str, list[str]] = field(default_factory=dict)
    answers: dict[str, dict[str, list[str]]] = field(default_factory=dict)
    polarity: dict[tuple[str, str], str] = field(default_factory=dict)
    followups: dict[str, list[str]] = field(default_factory=dict)

    def polarity_of(self, group: str, question: str) -> str | None:
        return self.polarity.get((group, question))


def answer_kind(template: str) -> str:
    if YES_WORD.search(template):
        return "yes"
    return "no" if NO_START.search(template) else "neutral"


def compatible(intent: str, condition: str, template: str, polarity: str | None) -> bool:
    if polarity is None or intent not in POLAR_INTENTS:
        return True
    kind = answer_kind(template)
    if kind == "neutral":
        return True
    if polarity == "open":
        return False
    good = condition in ("clear", "yes")
    if polarity == "clear":
        return (kind == "yes") == good
    if condition == "not_ahead":
        return False
    return (kind == "no") == good


@dataclass
class Report:
    accepted: dict[str, int] = field(default_factory=dict)
    problems: list[Problem] = field(default_factory=list)
    duplicates_across: list[Problem] = field(default_factory=list)
    removed_from_exam: list[Problem] = field(default_factory=list)

    def summary(self) -> dict[str, object]:
        by_file: dict[str, dict[str, int]] = {}
        for problem in self.problems:
            reasons = by_file.setdefault(problem.file, {})
            reasons[problem.reason] = reasons.get(problem.reason, 0) + 1
        return {"accepted": self.accepted, "rejected": by_file,
                "rejected_lines": [vars(problem) for problem in self.problems],
                "duplicates_between_training_files": [vars(problem) for problem in self.duplicates_across],
                "exam_entries_removed_as_training_duplicates": [vars(problem) for problem in self.removed_from_exam]}


def normal(text: str) -> str:
    return " ".join(re.sub(r"[^\w\s{}]", " ", text.lower()).split())


def slots_of(text: str) -> list[str]:
    return SLOT.findall(text)


def braces_balanced(text: str) -> bool:
    return SLOT.sub("", text).count("{") == 0 and SLOT.sub("", text).count("}") == 0


def text_problem(text: object, limit: int) -> str | None:
    if not isinstance(text, str):
        return "not a string"
    if not text.strip():
        return "empty"
    if text != text.strip() or "  " in text or "\n" in text:
        return "stray whitespace"
    if len(text) > limit:
        return f"longer than {limit} characters"
    if not braces_balanced(text):
        return "unbalanced braces"
    return None


def question_problem(intent: str, text: str) -> str | None:
    used = slots_of(text)
    if intent == "side_clear":
        if used != ["side"]:
            return "side_clear questions need exactly one {side}"
    elif used:
        return f"unexpected slots {sorted(set(used))}"
    named = {word.lower() for word in SIDE_WORD.findall(SLOT.sub("", text))}
    if intent == "compare_sides":
        return "names one side without the other" if len(named) == 1 else None
    return f"direction word {sorted(named)} outside compare_sides (ambiguous beside a side)" if named else None


def answer_problem(intent: str, condition: str, text: str) -> str | None:
    used = slots_of(text)
    required, optional = SLOTS[intent][condition]
    unknown = sorted(set(used) - set(SLOT_NAMES))
    if unknown:
        return f"unknown slots {unknown}"
    if len(used) != len(set(used)):
        return "repeated slot"
    extra = sorted(set(used) - required - optional)
    if extra:
        return f"slots {extra} not allowed for {intent}/{condition}"
    missing = sorted(required - set(used))
    if missing:
        return f"missing required slots {missing}"
    if FALSE_SENSES.search(text):
        return "claims a sense the robot does not have"
    if intent in ("go_dock", "out_of_scope", "identity", "greeting") and STARTED.search(text):
        return "claims to have started moving"
    if intent == "go_dock" and condition == "plan" and not (
            CONFIRM.search(text) and SCREEN.search(text) and NOT_STARTED.search(text)):
        return "plan must ask for on-screen confirmation and say it has not started"
    return None


def read(path: Path, name: str, report: Report) -> object:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        report.problems.append(Problem(name, "", "", -1, "", "file missing"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        report.problems.append(Problem(name, "", "", -1, "", f"unreadable: {error}"))
    return None


def polar_lists(name: str, group: str, items: object, report: Report) -> list[tuple[str | None, object]] | None:
    if isinstance(items, list):
        return [(None, text) for text in items]
    if isinstance(items, dict) and set(items) <= set(POLARITIES) and all(isinstance(v, list) for v in items.values()):
        return [(str(key), text) for key, values in items.items() for text in values]
    report.problems.append(Problem(name, group, "", -1, "", "intent does not hold a list or a polarity object"))
    return None


def load_questions(path: Path, name: str, report: Report,
                   polarity: dict[tuple[str, str], str] | None = None) -> dict[str, list[str]]:
    data = read(path, name, report)
    result: dict[str, list[str]] = {}
    if data is None:
        return result
    if not isinstance(data, dict):
        report.problems.append(Problem(name, "", "", -1, "", "top level is not an object"))
        return result
    for intent, raw in data.items():
        if intent not in INTENTS:
            report.problems.append(Problem(name, str(intent), "", -1, "", "unknown intent"))
            continue
        entries = polar_lists(name, intent, raw, report)
        if entries is None:
            continue
        if intent not in POLAR_INTENTS and any(key is not None for key, _ in entries):
            report.problems.append(Problem(name, intent, "", -1, "", "polarity is only for yes/no sector and dock intents"))
            continue
        seen: set[str] = set()
        kept = result.setdefault(intent, [])
        for index, (key, text) in enumerate(entries):
            reason = text_problem(text, MAX_QUESTION)
            if reason is None and isinstance(text, str):
                reason = question_problem(intent, text)
                if reason is None and normal(text) in seen:
                    reason = "duplicate in this file"
            if reason is not None:
                report.problems.append(Problem(name, intent, key or "", index, str(text), reason))
                continue
            if isinstance(text, str):
                seen.add(normal(text))
                kept.append(text)
                if key is not None and polarity is not None:
                    polarity[(intent, text)] = key
    report.accepted[name] = sum(len(v) for v in result.values())
    return result


def followup_problem(kind: str, text: str) -> str | None:
    named = {word.lower() for word in SIDE_WORD.findall(text)}
    if named:
        return f"direction word {sorted(named)} in a follow-up"
    if SLOT.search(text):
        return "follow-ups take no slots"
    return None


def load_followups(path: Path, name: str, report: Report,
                   polarity: dict[tuple[str, str], str]) -> dict[str, list[str]]:
    result: dict[str, list[str]] = {}
    if not path.exists():
        return result
    data = read(path, name, report)
    if not isinstance(data, dict):
        report.problems.append(Problem(name, "", "", -1, "", "top level is not an object"))
        return result
    for kind, raw in data.items():
        if kind not in FOLLOW_KINDS:
            report.problems.append(Problem(name, str(kind), "", -1, "", "unknown follow-up kind"))
            continue
        entries = polar_lists(name, kind, raw, report)
        if entries is None:
            continue
        seen: set[str] = set()
        kept = result.setdefault(kind, [])
        for index, (key, text) in enumerate(entries):
            reason = text_problem(text, MAX_QUESTION)
            if reason is None and isinstance(text, str):
                reason = followup_problem(kind, text)
                if reason is None and normal(text) in seen:
                    reason = "duplicate in this file"
            if reason is not None or not isinstance(text, str):
                report.problems.append(Problem(name, kind, key or "", index, str(text), reason or "not a string"))
                continue
            seen.add(normal(text))
            kept.append(text)
            if key is not None:
                polarity[(f"follow:{kind}", text)] = key
    report.accepted[name] = sum(len(v) for v in result.values())
    return result


def load_answers(path: Path, name: str, report: Report) -> dict[str, dict[str, list[str]]]:
    data = read(path, name, report)
    result: dict[str, dict[str, list[str]]] = {}
    if data is None:
        return result
    if not isinstance(data, dict):
        report.problems.append(Problem(name, "", "", -1, "", "top level is not an object"))
        return result
    for intent, conditions in data.items():
        if intent not in INTENTS:
            report.problems.append(Problem(name, str(intent), "", -1, "", "unknown intent"))
            continue
        if not isinstance(conditions, dict):
            report.problems.append(Problem(name, intent, "", -1, "", "intent does not hold an object"))
            continue
        for condition, items in conditions.items():
            if condition not in CONDITIONS[intent]:
                report.problems.append(Problem(name, intent, str(condition), -1, "", "unknown condition"))
                continue
            if not isinstance(items, list):
                report.problems.append(Problem(name, intent, condition, -1, "", "condition does not hold a list"))
                continue
            seen: set[str] = set()
            kept = result.setdefault(intent, {}).setdefault(condition, [])
            for index, text in enumerate(items):
                reason = text_problem(text, MAX_ANSWER)
                if reason is None and isinstance(text, str):
                    reason = answer_problem(intent, condition, text)
                    if reason is None and normal(text) in seen:
                        reason = "duplicate in this file"
                if reason is not None:
                    report.problems.append(Problem(name, intent, condition, index, str(text), reason))
                    continue
                if isinstance(text, str):
                    seen.add(normal(text))
                    kept.append(text)
    report.accepted[name] = sum(len(t) for c in result.values() for t in c.values())
    return result


def merge_questions(first: dict[str, list[str]], second: dict[str, list[str]], name: str,
                    report: Report) -> dict[str, list[str]]:
    merged = {intent: list(items) for intent, items in first.items()}
    for intent, items in second.items():
        target = merged.setdefault(intent, [])
        known = {normal(text) for text in target}
        for index, text in enumerate(items):
            if normal(text) in known:
                report.duplicates_across.append(Problem(name, intent, "", index, text, "also in the other question file"))
                continue
            known.add(normal(text))
            target.append(text)
    return merged


def without_training(exam: Bank, training: Bank, report: Report) -> Bank:
    trained_questions = {normal(text) for items in training.questions.values() for text in items}
    trained_answers = {normal(text) for c in training.answers.values() for items in c.values() for text in items}
    result = Bank()
    for intent, items in exam.questions.items():
        result.questions[intent] = []
        for index, text in enumerate(items):
            if normal(text) in trained_questions:
                report.removed_from_exam.append(Problem("exam/questions.json", intent, "", index, text,
                                                        "question also in training"))
            else:
                result.questions[intent].append(text)
    for intent, conditions in exam.answers.items():
        result.answers[intent] = {}
        for condition, items in conditions.items():
            result.answers[intent][condition] = []
            for index, text in enumerate(items):
                if normal(text) in trained_answers:
                    report.removed_from_exam.append(Problem("exam/answers.json", intent, condition, index, text,
                                                            "template also in training"))
                else:
                    result.answers[intent][condition].append(text)
    return result


def coverage(bank: Bank, name: str, report: Report) -> None:
    for intent in INTENTS:
        if not bank.questions.get(intent):
            report.problems.append(Problem(name, intent, "", -1, "", "no usable questions"))
        for condition in CONDITIONS[intent]:
            if not bank.answers.get(intent, {}).get(condition):
                report.problems.append(Problem(name, intent, condition, -1, "", "no usable templates"))


def load(root: Path) -> tuple[Bank, Bank, Report]:
    report = Report()
    polarity: dict[tuple[str, str], str] = {}
    names = ["train/questions-a.json", "train/questions-b.json"] + sorted(
        f"train/{path.name}" for path in (root / "train").glob("questions-*.json")
        if path.name not in ("questions-a.json", "questions-b.json"))
    merged = load_questions(root / names[0], names[0], report, polarity)
    for name in names[1:]:
        merged = merge_questions(merged, load_questions(root / name, name, report, polarity), name, report)
    training = Bank(merged, load_answers(root / "train/answers.json", "train/answers.json", report), polarity)
    training.followups = load_followups(root / "train/followups.json", "train/followups.json", report, polarity)
    exam_polarity: dict[tuple[str, str], str] = {}
    raw_exam = Bank(load_questions(root / "exam/questions.json", "exam/questions.json", report, exam_polarity),
                    load_answers(root / "exam/answers.json", "exam/answers.json", report), exam_polarity)
    exam = without_training(raw_exam, training, report)
    exam.polarity = exam_polarity
    coverage(training, "train", report)
    coverage(exam, "exam", report)
    return training, exam, report
