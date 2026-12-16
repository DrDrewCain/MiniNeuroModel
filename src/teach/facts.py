"""Conditions and slot facts for every intent, derived only from the printed state."""
from __future__ import annotations

from dataclasses import dataclass

from src.teach.scene import SECTORS, Checks, State, clear

INTENTS = ("nearest", "ahead", "side_clear", "behind", "most_open", "compare_sides", "dock_where", "dock_distance",
           "dock_direct", "last_move", "status", "go_dock", "out_of_scope", "identity", "greeting")
CONDITIONS = {
    "nearest": ("near", "none"), "ahead": ("clear", "blocked"), "side_clear": ("clear", "blocked"),
    "behind": ("clear", "blocked"), "most_open": ("default",), "compare_sides": ("differ", "same"),
    "dock_where": ("away", "docked"), "dock_distance": ("away", "docked"),
    "dock_direct": ("yes", "blocked", "not_ahead"), "last_move": ("moved", "still"),
    "status": ("idle", "driving", "docked", "blocked"), "go_dock": ("plan", "docked"),
    "out_of_scope": ("default",), "identity": ("default",), "greeting": ("default",),
}
STATE_FREE = ("out_of_scope", "identity", "greeting")
SIDES = ("left", "right")
EVEN = "neither"
UNREACHABLE = {("nearest", "none"): "the 10 m by 8 m room keeps a wall within the 5 m scan range in some sector"}
Fact = int | str


@dataclass(frozen=True)
class Claim:
    intent: str
    condition: str
    facts: tuple[tuple[str, Fact], ...]

    def get(self, name: str) -> Fact:
        for key, value in self.facts:
            if key == name:
                return value
        raise KeyError(name)

    def as_dict(self) -> dict[str, Fact]:
        return dict(self.facts)


def claim(intent: str, condition: str, **facts: Fact) -> Claim:
    if condition not in CONDITIONS[intent]:
        raise ValueError(f"{intent} has no condition {condition}")
    return Claim(intent, condition, tuple(sorted(facts.items())))


def unique(state: State, pick: int) -> str | None:
    hits = [name for name in SECTORS if state.range_of(name) == pick]
    return hits[0] if len(hits) == 1 else None


def sector_claim(state: State, checks: Checks, intent: str, sector: str, **extra: Fact) -> Claim | None:
    value = state.range_of(sector)
    if clear(value) != checks.can_drive(sector):
        return None
    return claim(intent, "clear" if clear(value) else "blocked", distance=value, **extra)


def dock_direct(state: State, straight: bool) -> Claim | None:
    if state.dock is None or state.bearing is None:
        return None
    if state.bearing != "ahead":
        return claim("dock_direct", "not_ahead", dock_direction=state.bearing, dock_distance=state.dock)
    ahead = state.range_of("ahead")
    if (ahead > state.dock) != straight:
        return None
    if straight:
        return claim("dock_direct", "yes", dock_direction="ahead", path="clear", dock_distance=state.dock)
    return claim("dock_direct", "blocked", dock_direction="ahead", path="blocked", distance=ahead,
                 dock_distance=state.dock)


def derive(state: State, checks: Checks, intent: str, side: str | None = None) -> Claim | None:
    if (intent == "side_clear") != (side is not None) or side is not None and side not in SIDES:
        raise ValueError("Only side_clear takes a side, and it must be left or right")
    if intent == "nearest":
        low = min(state.ranges)
        sector = unique(state, low)
        return None if sector is None else claim(intent, "near", distance=low, direction=sector)
    if intent in ("ahead", "behind"):
        return sector_claim(state, checks, intent, intent)
    if intent == "side_clear" and side is not None:
        return sector_claim(state, checks, intent, side, side=side)
    if intent == "most_open":
        high = max(state.ranges)
        sector = unique(state, high)
        return None if sector is None else claim(intent, "default", distance=high, open_direction=sector)
    if intent == "compare_sides":
        left, right = state.range_of("left"), state.range_of("right")
        if left == right:
            return claim(intent, "same", wider_side=EVEN)
        return claim(intent, "differ", wider_side="left" if left > right else "right")
    if intent in ("dock_where", "dock_distance", "go_dock"):
        if state.dock is None:
            return claim(intent, "docked", dock_distance=0)
        if intent == "dock_distance":
            return claim(intent, "away", dock_distance=state.dock)
        if intent == "go_dock" and state.status != "idle":
            return None
        if state.bearing is None:
            raise ValueError("A dock away from the robot needs a bearing")
        return claim(intent, "plan" if intent == "go_dock" else "away", dock_distance=state.dock,
                     dock_direction=state.bearing)
    if intent == "dock_direct":
        return dock_direct(state, checks.straight)
    if intent == "last_move":
        return claim(intent, "still", move="none") if state.move is None else claim(intent, "moved", move=state.move)
    if intent == "status":
        if state.status in ("idle", "driving") and state.dock is not None:
            return claim(intent, state.status, status=state.status, dock_distance=state.dock)
        return claim(intent, state.status, status=state.status)
    if intent in STATE_FREE:
        return claim(intent, "default", topic=intent)
    raise ValueError(f"Unknown intent {intent}")


def eligible(state: State, checks: Checks) -> list[tuple[str, str, str | None]]:
    found = []
    for intent in INTENTS:
        for side in (SIDES if intent == "side_clear" else (None,)):
            result = derive(state, checks, intent, side)
            if result is not None:
                found.append((intent, result.condition, side))
    return found
