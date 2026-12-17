from __future__ import annotations

import argparse
import csv
import json
import math
import statistics
from collections import defaultdict
from pathlib import Path

CREDIT = ("Rodrigues, T. A., Patrikar, J., Choudhry, A., Feldgoise, J., Arcot, V., Gahlaut, A., Lau, S., Moon, B., "
          "Wagner, B., Matthews, H. S., Scherer, S. and Samaras, C. Data Collected with Package Delivery Quadcopter "
          "Drone. Carnegie Mellon University KiltHub (2020). doi:10.1184/R1/12683453. CC BY 4.0.")
AIRBORNE_WATTS = 200.0
CLIMB_WINDOW = 5
LONGEST_STEP = 1.0
HOVERING_GROUND_SPEED = 0.4
HOVERING_CLIMB = 0.3
LEVEL_CLIMB = 0.5
LEVEL_TOP = 16.0
CRUISE_SPEED_BAND = 0.5
CRUISE_SAMPLES = 50
SLOW_AIRSPEED = 3.0


def flights_of(source: Path) -> dict[int, list[dict[str, str]]]:
    flights: dict[int, list[dict[str, str]]] = defaultdict(list)
    with source.open(newline="") as handle:
        for row in csv.DictReader(handle):
            if row["route"].startswith(("R", "H")):
                flights[int(row["flight"])].append(row)
    return flights


def phase_of(climb: float) -> str:
    if climb > LEVEL_CLIMB:
        return "climbing"
    if climb < -LEVEL_CLIMB:
        return "descending"
    return "level"


def samples_of(rows: list[dict[str, str]]) -> list[dict[str, float]]:
    times = [float(row["time"]) for row in rows]
    heights = [float(row["position_z"]) for row in rows]
    samples = []
    for i in range(CLIMB_WINDOW, len(rows) - CLIMB_WINDOW):
        row = rows[i]
        power = float(row["battery_voltage"]) * float(row["battery_current"])
        if power < AIRBORNE_WATTS:
            continue
        samples.append({"power": power, "step": min(LONGEST_STEP, times[i + 1] - times[i]), "height": heights[i],
                        "climb": (heights[i + CLIMB_WINDOW] - heights[i - CLIMB_WINDOW]) / (times[i + CLIMB_WINDOW] - times[i - CLIMB_WINDOW]),
                        "reading": float(row["wind_speed"]), "target": float(row["speed"]),
                        "ground": math.hypot(float(row["velocity_x"]), float(row["velocity_y"]))})
    return samples


def cruising(sample: dict[str, float]) -> bool:
    return abs(sample["climb"]) < HOVERING_CLIMB and abs(sample["ground"] - sample["target"]) < CRUISE_SPEED_BAND and sample["ground"] > 2


def anemometer(flights: dict[int, list[dict[str, float]]]) -> dict[str, float]:
    by_speed: dict[float, list[tuple[float, float]]] = defaultdict(list)
    for samples in flights.values():
        cruise = [sample for sample in samples if cruising(sample)]
        if len(cruise) >= CRUISE_SAMPLES:
            by_speed[cruise[0]["target"]].append((statistics.fmean(sample["ground"] for sample in cruise),
                                                  statistics.fmean(sample["reading"] for sample in cruise)))
    grounds = [statistics.median(ground for ground, _ in pairs) for _, pairs in sorted(by_speed.items())]
    readings = [statistics.median(reading for _, reading in pairs) for _, pairs in sorted(by_speed.items())]
    slope, offset = statistics.linear_regression(grounds, readings)
    return {"offset": round(offset, 3), "slope": round(slope, 4), "flights": sum(len(pairs) for pairs in by_speed.values())}


def weighted(samples: list[tuple[float, float, float]]) -> list[float]:
    seconds = sum(step for step, _, _ in samples)
    if not seconds:
        return [0, 0, 0]
    return [round(seconds, 1), round(sum(step * climb for step, climb, _ in samples) / seconds, 2),
            round(sum(step * air for step, _, air in samples) / seconds, 2)]


def summary(number: int, samples: list[dict[str, float]], first: dict[str, str], width: float, sensor: dict[str, float]) -> list[object]:
    level = [0.0] * math.ceil(LEVEL_TOP / width)
    moving: dict[str, list[tuple[float, float, float]]] = {"climbing": [], "descending": []}
    phases = {"slow": 0.0, "fast": 0.0, "climbing": 0.0, "descending": 0.0}
    hovering = []
    for sample in samples:
        step, climb = sample["step"], sample["climb"]
        airspeed = max(0.0, (sample["reading"] - sensor["offset"]) / sensor["slope"])
        phase = phase_of(climb)
        if phase == "level":
            level[min(len(level) - 1, math.floor(airspeed / width))] += step
            phases["slow" if airspeed < SLOW_AIRSPEED else "fast"] += sample["power"] * step
        else:
            moving[phase].append((step, climb, airspeed))
            phases[phase] += sample["power"] * step
        if sample["ground"] < HOVERING_GROUND_SPEED and abs(climb) < HOVERING_CLIMB:
            hovering.append(sample["reading"])
    energy = sum(sample["power"] * sample["step"] for sample in samples)
    return [number, round(float(first["payload"])), float(first["speed"]), round(statistics.fmean(sample["height"] for sample in samples)),
            round(energy), round(sum(sample["step"] for sample in samples), 1), round(statistics.median(hovering), 1) if hovering else None,
            [round(time, 1) for time in level], weighted(moving["climbing"]), weighted(moving["descending"]),
            [round(phases[name]) for name in ("slow", "fast", "climbing", "descending")]]


def table(source: Path, width: float) -> dict[str, object]:
    rows = flights_of(source)
    samples = {number: samples_of(flight) for number, flight in rows.items()}
    sensor = anemometer({number: found for number, found in samples.items() if rows[number][0]["route"].startswith("R")})
    return {"credit": CREDIT,
            "aircraft": "DJI Matrice 100, 3.68 kg take-off mass before payload",
            "method": ("Airborne rows only (battery power at least 200 W). Climb is the change of GNSS height over two "
                       "seconds. The airframe anemometer reads high: the median over flights of its mean over both cruise "
                       "legs, where head and tail wind cancel, is offset plus slope times ground speed at each programmed "
                       "speed, so horizontal airspeed is "
                       "(reading - offset) / slope, never below zero. Level flight (climb within 0.5 m/s) is kept as "
                       "seconds per airspeed bin; climbing and descending as seconds with their time-weighted climb rate "
                       "and airspeed. Measured joules are also kept per phase: level under 3 m/s airspeed, level at 3 m/s "
                       "and over, climbing, descending."),
            "airspeedBin": width,
            "anemometer": sensor,
            "columns": ["flight", "payloadGrams", "programmedSpeed", "altitudeMetres", "energyJoules", "airborneSeconds",
                        "hoverAnemometer", "levelSeconds", "climbing", "descending", "phaseJoules"],
            "moving": ["seconds", "climb", "airspeed"],
            "phases": ["slow", "fast", "climbing", "descending"],
            "slowAirspeed": SLOW_AIRSPEED,
            "flights": [summary(number, samples[number], rows[number][0], width, sensor) for number in sorted(rows)]}


def main() -> None:
    parser = argparse.ArgumentParser(description="Reduce the CMU Matrice 100 delivery flights to a small per-flight table.")
    parser.add_argument("source", type=Path)
    parser.add_argument("target", type=Path)
    parser.add_argument("--airspeed-bin", type=float, default=1.0)
    arguments = parser.parse_args()
    arguments.target.write_text(json.dumps(table(arguments.source, arguments.airspeed_bin), separators=(",", ":")) + "\n")


if __name__ == "__main__":
    main()
