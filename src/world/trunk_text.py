from __future__ import annotations

from .trips import FEATURES, Trip

WORDS = {"drone": "Drone", "rover": "Rover"}


def whole(value: float) -> str:
    return str(round(value))


def tenth(value: float) -> str:
    return f"{value:.1f}"


def situation_text(trip: Trip) -> str:
    f = dict(zip(FEATURES, trip.features, strict=True))
    kind = "drone" if f["drone"] else "rover"
    parts = [
        f"{WORDS[kind]} delivery.",
        f"Charge {whole(f['charge'])} percent.",
        f"Parcel {tenth(f['payload'])} kg.",
        f"First leg {whole(f['first_length'])} m, straight {whole(f['first_straight'])} m, climb {tenth(f['first_climb'])} m.",
        f"Second leg {whole(f['second_length'])} m, straight {whole(f['second_straight'])} m, climb {tenth(f['second_climb'])} m.",
        f"{whole(f['open_orders'])} orders open, {whole(f['free_machines'])} machines free, due in {whole(f['due_in'])} s.",
    ]
    if kind == "rover":
        parts.append(f"{whole(f['first_crossings'])} and {whole(f['second_crossings'])} crossings, {whole(f['people'])} people and {whole(f['cars'])} cars near the route.")
    parts.append(f"Air {tenth(f['temperature'])} C, wind {tenth(f['windSpeed'])} m/s gusting {tenth(f['windGust'])}, rain {tenth(f['rain'])} mm/h, snow {tenth(f['snow'])} cm/h, visibility {whole(f['visibility'])} m, daylight {tenth(f['daylight'])}.")
    return " ".join(parts)
