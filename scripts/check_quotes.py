from __future__ import annotations

import argparse
import json
from pathlib import Path

from src.world.quote_check import error_table, recalibrated_error
from src.world.trips import Trip, load_trips, split_trips


def parser() -> argparse.ArgumentParser:
    cli = argparse.ArgumentParser(description="Compare the planner's quote with what the simulator measured")
    cli.add_argument("--data", type=Path, default=Path("data/trips-01"))
    cli.add_argument("--held-drone-places", default="canyon")
    cli.add_argument("--held-rover-places", default="boston,tokyo,sydney")
    cli.add_argument("--output", type=Path, default=None)
    return cli


def line(label: str, stats: dict[str, float]) -> str:
    if not stats.get("n"):
        return f"  {label:<26} n=0"
    return (f"  {label:<26} n={int(stats['n']):>5}  measured {stats['measured_mean']:>8.2f}  quoted {stats['quoted_mean']:>8.2f}"
            f"  bias {stats['bias']:>+8.2f}  MAE {stats['mae']:>7.2f}  MAPE {100 * stats['mape']:>5.1f}%  R2 {stats['r2']:>6.3f}")


def recalibration(trips: list[Trip], machine: str, held: tuple[str, ...]) -> dict[str, dict[str, dict[str, float]]]:
    mine = [t for t in trips if t.machine == machine]
    split = split_trips(mine, held_places=held)
    if not split.train:
        return {}
    out = {"held-out seeds": recalibrated_error(split.train, split.seeds)}
    if split.place:
        out[f"held-out places {'+'.join(held)}"] = recalibrated_error(split.train, split.place)
    return out


def main() -> None:
    args = parser().parse_args()
    trips = load_trips(args.data.glob("*.json.gz"))
    table = error_table(trips)
    held = {"drone": tuple(args.held_drone_places.split(",")), "rover": tuple(args.held_rover_places.split(","))}
    recalibrated = {m: recalibration(trips, m, held[m]) for m in table}
    report: dict[str, object] = {"rows": len(trips), "table": table, "recalibrated": recalibrated}
    for machine, groups in table.items():
        for quantity in ("seconds", "energy"):
            print(f"{machine} {quantity}")
            for label, values in groups.items():
                print(line(label, values[quantity]))
    for machine, parts in recalibrated.items():
        for label, values in parts.items():
            for quantity, stats in values.items():
                print(line(f"{machine} {quantity} linear fix, {label}", stats))
    if args.output:
        args.output.write_text(json.dumps(report, indent=2, allow_nan=True) + "\n")


if __name__ == "__main__":
    main()
