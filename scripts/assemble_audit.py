"""Gather local experiment measurements and verify them before publishing one JSON file."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from xml.etree import ElementTree

from scripts.edge_demo import checkpoint_files, sha256
from scripts.verify_edge import verify_audit


def read(path: Path) -> dict:
    with path.open() as f:
        value = json.load(f)
    if not isinstance(value, dict):
        raise ValueError("Expected a JSON object")
    return value


def test_results(path: Path) -> dict:
    cases = list(ElementTree.parse(path).iter("testcase"))
    if not cases or any(c.find("failure") is not None or c.find("error") is not None for c in cases):
        raise ValueError("Need a passing test run")
    names = [c.attrib["classname"] + "." + c.attrib["name"] for c in cases if c.find("skipped") is None]
    return {"passed": len(names), "skipped": len(cases) - len(names), "cases": names, "sha256": sha256(path)}


def assemble(root: Path, run: Path, streams: list[Path], tests: Path) -> dict:
    files = checkpoint_files(root, run)
    model = files["model.pt"].parent
    stages: list[dict] = []
    for folder in streams:
        manifest = read(folder / "manifest.json")
        if manifest["sha256"] != sha256(folder / "batches.pt"):
            raise ValueError("Packed stream hash mismatch")
        if stages and stages[-1]["sha256"] != manifest["parent_stream"]:
            raise ValueError("Missing previous training stream")
        stages.append(manifest)
    probes = {path.stem: read(path) for path in sorted(model.glob("*.json"))
              if path.name.startswith(("greedy-", "search-"))}
    parent = model.parent / "general-next-token-06"
    previous = {}
    if model != parent:
        previous = {"training": read(parent / "metrics.json"), "language": read(parent / "comparison.json")}
        for path in parent.glob("greedy-*.json"):
            probes[path.stem] = read(path)
    contrast = model.parent / "general-next-token-06b"
    probes["greedy-06b"] = read(contrast / "greedy-06b.json")
    motion = read(run / "metrics.json")
    transitions = [json.loads(line) for line in (run / "stream.jsonl").read_text().splitlines()]
    experiments = {}
    for adapter in ("06b", "06c"):
        file = model.parent / ("online-language-" + adapter) / "wording.json"
        if file.exists():
            experiments[adapter] = {"scores": read(file)["runs"]["online-language-" + adapter],
                                    "setup": read(model.parent / ("grounded-" + adapter) / "metrics.json")}
    return {
        "schema": "minimac.edge.v1", "run": run.name, "simulation_only": True,
        "scope": {"sources": "Local corpus files and simulated trajectories. No external model calls.",
                  "selection": "Lowest validation loss in each stream. Validation excluded from reported tests.",
                  "limitations": ["Original pretraining overlap unknown", "Next-token scores do not test factuality",
                                  "Fixed simulator dynamics and constrained command grammar",
                                  "Synthetic speech on a Mac. No board or physical actuation tested."],
                  "feedback": "One optimizer update per observed action. Replay is a separate training input.",
                  "records": "Observed inputs, candidate costs, decisions and outcomes. Timings depend on host load."},
        "guardrails": {"direct_hardware_access": False, "voice_requires_matching_typed_route": True,
                       "max_ticks_per_route": 48, "max_commands": 6, "stop_words": ["stop", "cancel", "halt"],
                       "motion_inputs": "Independent command grammar. Text completions never select a route."},
        "training": read(model / "metrics.json"), "streams": stages, "intermediate": previous,
        "language": read(model / "comparison.json"), "generation": probes,
        "loop_correction_trial": read(contrast / "metrics.json"),
        "feedback": motion, "observations": transitions,
        "grounding": read(files["language-adapter.pt"].parent / "metrics.json"),
        "wording": read(run / "wording.json"), "adapter_trials": experiments,
        "state_reader": read(run / "reader/metrics.json"), "distillation": read(run / "policy/metrics.json"),
        "demonstrations": {mode: read(run / f"{mode}-final.json") for mode in ("planner", "student")},
        "tests": test_results(tests),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", required=True)
    parser.add_argument("--streams", nargs="+", type=Path, required=True)
    parser.add_argument("--tests", type=Path, required=True, help="Local JUnit report for this build")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    run = root / "checkpoints" / args.run
    report = assemble(root, run, args.streams, args.tests)
    verify_audit(report)
    target = run / "performance.json"
    encoded = json.dumps(report, indent=2, allow_nan=False) + "\n"
    with target.open("x") as out:
        out.write(encoded)
    print(target, sha256(target))


if __name__ == "__main__":
    main()
