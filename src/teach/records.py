"""JSON records for scenes, claims and exchanges, read back with strict type checks."""
from __future__ import annotations

from dataclasses import dataclass

from src.continual.robot_world import Pose
from src.teach.facts import Claim, Fact, claim
from src.teach.scene import Scene

Json = dict[str, object]


@dataclass(frozen=True)
class Exchange:
    intent: str
    condition: str
    side: str | None
    bank_question: str
    question: str
    spoken: bool
    template: str
    form: int
    facts: Claim
    answer: str


def text(data: Json, key: str) -> str:
    value = data.get(key)
    if not isinstance(value, str):
        raise ValueError(f"{key} must be a string")
    return value


def optional_text(data: Json, key: str) -> str | None:
    value = data.get(key)
    if value is not None and not isinstance(value, str):
        raise ValueError(f"{key} must be a string or null")
    return value


def integer(data: Json, key: str) -> int:
    value = data.get(key)
    if type(value) is not int:
        raise ValueError(f"{key} must be an integer")
    return value


def flag(data: Json, key: str) -> bool:
    value = data.get(key)
    if type(value) is not bool:
        raise ValueError(f"{key} must be true or false")
    return value


def mapping(data: Json, key: str) -> Json:
    value = data.get(key)
    if not isinstance(value, dict) or not all(isinstance(k, str) for k in value):
        raise ValueError(f"{key} must be an object")
    return {str(k): v for k, v in value.items()}


def items(data: Json, key: str) -> list[Json]:
    value = data.get(key)
    if not isinstance(value, list):
        raise ValueError(f"{key} must be a list")
    result = []
    for entry in value:
        if not isinstance(entry, dict):
            raise ValueError(f"{key} must hold objects")
        result.append({str(k): v for k, v in entry.items()})
    return result


def pose_of(value: object) -> Pose:
    if (not isinstance(value, list) or len(value) != 3
            or not all(type(part) in (int, float) and isinstance(part, (int, float)) for part in value)):
        raise ValueError("A pose is three numbers")
    return Pose(float(value[0]), float(value[1]), float(value[2]))


def scene_record(scene: Scene) -> Json:
    return {"scenario": scene.scenario, "seed": scene.seed, "kind": scene.kind, "index": scene.index,
            "pose": list(scene.pose), "previous": None if scene.previous is None else list(scene.previous),
            "mode": scene.mode, "id": scene.ident}


def scene_from(data: Json) -> Scene:
    previous = data.get("previous")
    scene = Scene(text(data, "scenario"), integer(data, "seed"), text(data, "kind"), integer(data, "index"),
                  pose_of(data.get("pose")), None if previous is None else pose_of(previous), text(data, "mode"))
    if data.get("id") != scene.ident:
        raise ValueError("Scene id does not match its fields")
    return scene


def facts_record(value: Claim) -> Json:
    return {"intent": value.intent, "condition": value.condition, "facts": dict(value.facts)}


def facts_from(data: Json) -> Claim:
    raw = mapping(data, "facts")
    values: dict[str, Fact] = {}
    for key, value in raw.items():
        if type(value) is int:
            values[key] = value
        elif isinstance(value, str):
            values[key] = value
        else:
            raise ValueError(f"Fact {key} must be an integer or a string")
    return claim(text(data, "intent"), text(data, "condition"), **values)


def exchange_record(exchange: Exchange) -> Json:
    return {"intent": exchange.intent, "condition": exchange.condition, "side": exchange.side,
            "bank_question": exchange.bank_question, "question": exchange.question, "spoken": exchange.spoken,
            "template": exchange.template, "form": exchange.form, "claim": facts_record(exchange.facts),
            "answer": exchange.answer}


def exchange_from(data: Json) -> Exchange:
    return Exchange(text(data, "intent"), text(data, "condition"), optional_text(data, "side"),
                    text(data, "bank_question"), text(data, "question"), flag(data, "spoken"), text(data, "template"),
                    integer(data, "form"), facts_from(mapping(data, "claim")), text(data, "answer"))
