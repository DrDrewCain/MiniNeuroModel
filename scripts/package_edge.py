"""Bundle one verified online run with its local CPU runtime, excluding data and preferences."""
from __future__ import annotations

import argparse
import io
import tarfile
from pathlib import Path

from scripts.edge_demo import checkpoint_files, sha256

RUNTIME = {
    "scripts": ("edge_demo", "adapt_world", "assess_wording", "ground_world", "continue_local",
                "refine_local", "pretrain", "voice_activity", "reason_edge", "train_reader", "verify_edge",
                "text_quality"),
    "src": ("__init__",),
    "src/continual": ("__init__", "online_world", "guarded"),
    "src/data": ("__init__", "data_pipeline", "motion"),
    "src/model": ("__init__", "attention", "embeddings", "feedforward", "grounded", "llm",
                  "normalization", "policy", "recall", "reasoning", "sequence", "sparse", "transformer_block",
                  "world"),
    "src/neurobio": ("__init__", "autonomous_learning", "dendritic", "eprop_optimizer",
                     "hippocampal_memory", "homeostasis", "liquid_dynamics", "neuromodulation",
                     "predictive_coding", "sleep_consolidation", "working_memory"),
    "src/tokenization": ("__init__", "bpe_tokenizer"),
}


def package(root: Path, run: Path, tokenizer: Path, clip: Path, output: Path) -> None:
    tracked = checkpoint_files(root, run)
    model = tracked["model.pt"].parent
    world = tracked["dynamics.pt"].parent
    files = {path.relative_to(root): path for path in (*tracked.values(), run / "metrics.json",
             world / "metrics.json", run / "wording.json", model / "comparison.json")}
    for folder, weights in (("reader", "reader.pt"), ("policy", "student.pt")):
        for part in (weights, "metrics.json"):
            candidate = run / folder / part
            files[candidate.relative_to(root)] = candidate
    for folder, modules in RUNTIME.items():
        for module in modules:
            name = Path(folder) / f"{module}.py"
            files[name] = root / name
    for component in ("merges.json", "vocab.json", "config.json"):
        files[Path("data/tokenizer") / component] = tokenizer / component
    files[Path("LICENSE")] = root / "LICENSE"
    files[Path("README.md")] = root / "EDGE.md"
    files[Path("requirements.txt")] = root / "requirements-edge.txt"
    files[Path("synthetic-speech.wav")] = clip
    files[Path("performance.json")] = run / "performance.json"
    for name, path in files.items():
        if not path.is_file() or path.is_symlink() or ".." in name.parts or name.is_absolute():
            raise ValueError(f"Invalid edge file {name}")
    with tarfile.open(output, "x", dereference=True) as archive:
        for name, path in sorted(files.items()):
            archive.add(path, arcname=f"minimac-edge/{name.as_posix()}", recursive=False)
        selection = (run.name + "\n").encode()
        info = tarfile.TarInfo("minimac-edge/edge-run.txt")
        info.size = len(selection)
        archive.addfile(info, io.BytesIO(selection))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", required=True)
    parser.add_argument("--tokenizer", type=Path, required=True)
    parser.add_argument("--test-clip", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    run = (root / "checkpoints" / args.run).resolve()
    package(root, run, args.tokenizer, args.test_clip, args.output)
    print(args.output, args.output.stat().st_size, sha256(args.output))


if __name__ == "__main__":
    main()
