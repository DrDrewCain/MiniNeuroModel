"""Continue a dense or routed MiniMac. A validation plateau starts a held-out growth trial."""
from __future__ import annotations

import argparse
from collections.abc import Callable, Mapping, Sequence
from dataclasses import asdict, dataclass, field
import json
import math
from pathlib import Path
import shutil
import time

import torch
import torch.nn.functional as F

from scripts.language_runtime import BPETokenizer, load_base, sha256, tokenizer_hashes
from src.model.feedforward import SwiGLU
from src.model.growth import (CALIBRATION_FLOOR, DIVERGENCE_FLOOR, REPLICA_FLOOR, RESERVE, SHARE_FLOOR, Z_FLOOR,
                              AdamW, Backoff, Judge, NoiseFloor, Plan, Record, Status, Thresholds, Trainer,
                              available_memory, expert_bytes, parameter_bytes, price_rule, refusal, reload_report,
                              routes, rows_digest, run_trial, snapshot_bytes, state_bytes, training_refusal, verdict)
from src.model.llm import ContinualLLM
from src.model.sparse import SPLITS, RoutedSwiGLU, capacity

WIDE = "validation_wide"
PLATEAU_TOLERANCE = 1e-5


def evaluate(model: ContinualLLM, data: torch.Tensor) -> dict[str, float]:
    model.eval()
    loss = correct = total = 0.
    with torch.no_grad():
        for batch in data.split(2):
            y = batch[:, 1:].flatten()
            logits = model(batch[:, :-1])[0].flatten(0, 1)
            loss += float(F.cross_entropy(logits, y, reduction="sum"))
            correct += int((logits.argmax(1) == y).sum())
            total += len(y)
    return dict(loss=loss / total, accuracy=correct / total, tokens=int(total))


@dataclass
class Session:
    backoff: Backoff
    validation_sha256: str
    pool_sha256: str
    pool_rows: int
    trial_rows: int
    cursor: int = 0
    inherited: list[float] = field(default_factory=list)
    carried: Record = field(default_factory=dict)
    pricing: Record = field(default_factory=dict)
    noise: NoiseFloor = field(default_factory=NoiseFloor)
    conditions: Record = field(default_factory=dict)
    tokens: int = 0
    discarded_tokens: int = 0
    history: list[Record] = field(default_factory=list)
    validation: list[Record] = field(default_factory=list)
    trials: list[Record] = field(default_factory=list)
    growth: list[Record] = field(default_factory=list)
    status: Record = field(default_factory=dict)

    def heldout(self) -> Record:
        return dict(cursor=self.cursor, pool_rows=self.pool_rows, rows_per_trial=self.trial_rows,
                    trials_left=(self.pool_rows - self.cursor) // self.trial_rows, pool_sha256=self.pool_sha256)

    def record(self) -> Record:
        return dict(backoff=dict(self.backoff.state(), validation_sha256=self.validation_sha256),
                    heldout=self.heldout(), carried=self.carried, price_rule=self.pricing,
                    noise_floor=dict(self.noise.state(), conditions=self.conditions), tokens=self.tokens,
                    discarded_tokens=self.discarded_tokens, history=self.history, validation=self.validation,
                    trials=self.trials, growth=self.growth, trial_status=self.status)


def parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--parent", type=Path, default=Path("checkpoints/current/model.pt"))
    parser.add_argument("--tokenizer", type=Path)
    parser.add_argument("--data", type=Path, default=Path("data/stream-07/batches.pt"))
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--status", type=Path)
    parser.add_argument("--wait", action="store_true")
    parser.add_argument("--steps", type=int, default=24)
    parser.add_argument("--interval", type=int, default=8)
    parser.add_argument("--rows", type=int, default=2)
    parser.add_argument("--offset", type=int, default=0, help="First stream row to train on")
    parser.add_argument("--lr", type=float, default=2.5e-5, help="Constant AdamW learning rate")
    parser.add_argument("--validation-rows", type=int, default=4, help="Plateau rows per validation source")
    parser.add_argument("--trial-rows", type=int, default=32, help="Fresh held-out rows scored by each trial")
    parser.add_argument("--trial-steps", type=int, help="Steps per trial branch; default one plateau window")
    parser.add_argument("--patience", type=int, default=2)
    parser.add_argument("--min-gain", type=float, default=.001)
    parser.add_argument("--z", type=float, default=2.)
    parser.add_argument("--price", type=float, help="Nats per token per million added parameters; default by rule")
    parser.add_argument("--min-share", type=float, default=.5, help="Fraction of an even share of layer tokens")
    parser.add_argument("--min-divergence", type=float, default=1e-6, help="Relative L2 distance from the donor")
    parser.add_argument("--replicas", type=int, default=1,
                        help="Control replicas in shuffled row order per trial once the noise floor is calibrated")
    parser.add_argument("--calibration-replicas", type=int, default=4,
                        help="Control replicas in a lineage's first trial, which calibrates the noise floor")
    parser.add_argument("--max-looks", type=int, default=4, help="Trial windows a trial may extend to")
    parser.add_argument("--split", choices=SPLITS, default="principal",
                        help="principal divides the donor's traffic by two-means of its inputs; copy keeps the "
                             "donor's router row with a tiny random offset")
    return parser


def problems(args: argparse.Namespace) -> list[str]:
    found = []
    if min(args.rows, args.steps, args.interval, args.patience, args.validation_rows) < 1 or args.offset < 0:
        found.append("rows, steps, interval, patience and validation rows must be positive and the offset nonnegative")
    if args.trial_rows < 2:
        found.append("a trial needs at least two held-out rows")
    if args.trial_steps is not None and args.trial_steps < 1:
        found.append("a trial needs at least one step")
    if not (math.isfinite(args.lr) and 0 < args.lr <= .01):
        found.append("the learning rate must be in (0, 0.01]")
    if not (math.isfinite(args.min_gain) and 0 < args.min_gain < 1):
        found.append("min-gain must be in (0, 1)")
    if not (math.isfinite(args.z) and args.z >= Z_FLOOR):
        found.append(f"z must be at least {Z_FLOOR:g}")
    if args.price is not None and not (math.isfinite(args.price) and args.price > 0):
        found.append("an explicit price must be positive")
    if not (math.isfinite(args.min_share) and SHARE_FLOOR <= args.min_share <= 1):
        found.append(f"min-share must be from {SHARE_FLOOR:g} to 1")
    if not (math.isfinite(args.min_divergence) and args.min_divergence >= DIVERGENCE_FLOOR):
        found.append(f"min-divergence must be at least {DIVERGENCE_FLOOR:g}")
    if args.replicas < REPLICA_FLOOR:
        found.append(f"replicas must be at least {REPLICA_FLOOR}")
    if args.calibration_replicas < CALIBRATION_FLOOR:
        found.append(f"calibration-replicas must be at least {CALIBRATION_FLOOR}")
    if args.max_looks < 1:
        found.append("max-looks must be at least 1")
    return found


def conditions(args: argparse.Namespace) -> Record:
    return dict(lr=args.lr, trial_steps=args.trial_steps or args.patience * args.interval, rows=args.rows,
                trial_rows=args.trial_rows)


def tensors(value: object, name: str) -> dict[str, torch.Tensor]:
    if not isinstance(value, dict) or not value or not all(isinstance(v, torch.Tensor) for v in value.values()):
        raise ValueError(f"{name} must map source names to row tensors")
    return {str(k): v for k, v in value.items() if isinstance(v, torch.Tensor)}


def interleave(groups: Sequence[torch.Tensor]) -> torch.Tensor:
    keys = sorted(((j + .5) / len(g), s, j) for s, g in enumerate(groups) for j in range(len(g)))
    return torch.stack([groups[s][j] for _, s, j in keys]).long()


def row_set(rows: torch.Tensor) -> set[bytes]:
    return {row.numpy().tobytes() for row in rows.long()}


def held_out(data: Mapping[str, object], validation_rows: int) -> tuple[torch.Tensor, torch.Tensor, str]:
    sources = list(tensors(data.get("validation"), "validation").values())
    if any(len(x) < validation_rows for x in sources):
        raise ValueError("Every validation source needs the requested plateau rows")
    val = torch.cat([x[:validation_rows] for x in sources]).long()
    if WIDE in data:
        pool, name = interleave(list(tensors(data[WIDE], WIDE).values())), WIDE
    else:
        rest = [x[validation_rows:] for x in sources if len(x) > validation_rows]
        if not rest:
            raise ValueError("No held-out rows remain after the plateau rows")
        pool, name = interleave(rest), "validation rows after the plateau rows"
    if pool.shape[1] != val.shape[1]:
        raise ValueError("Held-out and validation rows must have the same width")
    if row_set(pool) & row_set(val):
        raise ValueError("Held-out trial rows overlap the plateau validation rows")
    return val, pool, name


def inherit_noise(previous: object, same_rows: bool, settings: Record) -> tuple[NoiseFloor, str]:
    record = previous.get("noise_floor") if isinstance(previous, dict) else None
    if not isinstance(record, dict):
        return NoiseFloor(), "none: the parent recorded no noise floor"
    if not same_rows:
        return NoiseFloor(), "restarted: the parent validated on different rows"
    if record.get("conditions") != settings:
        return NoiseFloor(), "restarted: learning rate, trial length or rows changed"
    try:
        return NoiseFloor.load(record), "continued"
    except ValueError as error:
        return NoiseFloor(), f"restarted: {error}"


def inherit(parent: Path, base: int, validation: str, pool: str, pool_rows: int, trial_rows: int,
            settings: Record | None = None) -> Session:
    metrics = parent.parent / "metrics.json"
    previous = json.loads(metrics.read_text()) if metrics.exists() else {}
    backoff = previous.get("backoff") if isinstance(previous, dict) else None
    heldout = previous.get("heldout") if isinstance(previous, dict) else None
    backoff = backoff if isinstance(backoff, dict) else {}
    heldout = heldout if isinstance(heldout, dict) else {}
    rejections = backoff.get("rejections", 0)
    rejections = rejections if type(rejections) is int and rejections >= 0 else 0
    plateau = backoff.get("plateau", [])
    plateau = [float(x) for x in plateau] if isinstance(plateau, list) and all(
        type(x) in (int, float) and math.isfinite(x) and x >= 0 for x in plateau) else []
    same_rows = backoff.get("validation_sha256") == validation
    cursor = heldout.get("cursor", 0)
    same_pool = heldout.get("pool_sha256") == pool and type(cursor) is int and 0 <= cursor <= pool_rows
    carried: Record = dict(source=str(metrics) if metrics.exists() else None, rejections=rejections,
                           plateau=("offered" if plateau and same_rows else
                                    "none: the parent recorded no plateau" if not plateau else
                                    "none: the parent validated on different rows"),
                           cursor=("continued" if same_pool else
                                   "restarted: the parent recorded no cursor for this pool"))
    noise, carried["noise_floor"] = inherit_noise(previous, same_rows, settings or {})
    return Session(Backoff(base, rejections), validation, pool, pool_rows, trial_rows,
                   cursor if same_pool and type(cursor) is int else 0, plateau if same_rows else [], carried,
                   noise=noise, conditions=dict(settings or {}))


def run(trainer: Trainer, stream: torch.Tensor, val: torch.Tensor, pool: torch.Tensor, probe: torch.Tensor,
        args: argparse.Namespace, session: Session, publish: Callable[[str], None], workdir: Path,
        judge: Judge = verdict) -> dict[str, float]:
    net = trainer.model
    window = args.patience * args.interval
    trial_steps = args.trial_steps or window
    session.pricing = price_rule(args.min_gain, net, window, trial_steps, args.price)
    price = session.pricing["price"]
    if not isinstance(price, float):
        raise TypeError("The price rule must produce a number")
    limits = Thresholds(args.z, price, args.min_share, args.min_divergence)
    backoff = session.backoff
    targets = args.rows * (stream.shape[1] - 1)
    start = time.monotonic()

    def batch(step: int) -> torch.Tensor:
        offset = args.offset + (step-1)*args.rows
        return stream[offset:offset+args.rows].long()

    def log(step: int, loss: float, layers: list[list[int]]) -> None:
        if any(row and sum(row) != targets for row in layers):
            raise RuntimeError("Invalid token routing")
        session.tokens += targets
        session.history.append(dict(step=step, loss=loss, routes=layers, seconds=time.monotonic()-start))
        print(step, round(loss, 4), round(time.monotonic()-start, 2), flush=True)

    def validate(step: int) -> dict[str, float]:
        publish("Validating")
        result = evaluate(net, val)
        print("Validation", result, flush=True)
        session.validation.append(dict(step=step, **result))
        return result

    def progress(status: Status) -> None:
        session.status = asdict(status)
        publish("Growth trial")

    result = validate(0)
    inherited = session.inherited
    if inherited and math.isclose(inherited[-1], result["loss"], rel_tol=PLATEAU_TOLERANCE, abs_tol=0.):
        backoff.plateau = list(inherited)
        session.carried["plateau"] = f"continued with {backoff.waited} validations since the parent's last trial"
    else:
        if inherited:
            session.carried["plateau"] = "restarted: the parent's last validation loss differs from this one"
        if session.noise.trials:
            session.noise = NoiseFloor()
            session.carried["noise_floor"] = "restarted: the parent's last validation loss differs from this one"
        backoff.restart(result["loss"])
    publish("Evaluated parent")
    step = 0
    while step < args.steps:
        step += 1
        publish("Training")
        log(step, trainer.step(batch(step)), routes(net))
        if step % args.interval and step != args.steps:
            continue
        result = validate(step)
        backoff.observe(result["loss"])
        publish("Validated")
        looks = min(args.max_looks, (args.steps - step) // trial_steps)
        if looks < 1 or not backoff.due(args.min_gain):
            continue
        memory = available_memory()
        refused = (f"Trial refused: the held-out pool is used up ({session.cursor} of {session.pool_rows} rows "
                   f"spent, {args.trial_rows} needed)" if session.cursor + args.trial_rows > session.pool_rows
                   else refusal(shutil.disk_usage(workdir).free, memory, snapshot_bytes(net), expert_bytes(net)))
        if refused:
            print(refused, flush=True)
            session.trials.append(dict(step=step, accepted=False, refused=refused, memory_available=memory,
                                       backoff=backoff.state()))
            backoff.restart(result["loss"])
            publish("Trial refused")
            continue
        trigger, first = step, session.cursor
        plan = Plan(trial_steps, looks, args.replicas if session.noise.trials else args.calibration_replicas,
                    args.split)
        batches = [batch(step + i) for i in range(1, plan.steps + 1)]
        heldout = pool[first:first + args.trial_rows]
        trial = run_trial(trainer, batches, heldout, probe, workdir, limits, plan, session.noise, judge,
                          backoff.rejections, progress)
        session.cursor += args.trial_rows
        session.noise.add(trial.control_means())
        backoff.update(trial.accepted)
        for entry in trial.kept.training:
            step += 1
            log(step, entry.loss, entry.routes)
        session.discarded_tokens += targets * (trial.steps + plan.replicas * plan.steps)
        if trial.accepted:
            session.growth.append(dict(step=trigger, reason="accepted trial", **trial.growth))
        session.trials.append(dict(step=trigger, memory_available=memory, backoff=backoff.state(),
                                   heldout_range=[first, session.cursor], **trial.record()))
        session.status = {}
        print("Trial", "accepted" if trial.accepted else "rejected", trial.verdict["failed"], flush=True)
        result = validate(step)
        backoff.restart(result["loss"])
        publish("Trial finished")
    return result


def distinct_experts(model: ContinualLLM) -> int:
    total = 0
    for module in model.modules():
        if isinstance(module, RoutedSwiGLU):
            experts = [expert for expert in module.experts if isinstance(expert, SwiGLU)]
            total += sum(not torch.equal(expert.w2.weight, experts[0].w2.weight) for expert in experts[1:])
    return total


def main() -> None:
    cli = parser()
    args = cli.parse_args()
    found = problems(args)
    if found:
        cli.error("; ".join(found))
    torch.set_num_threads(4)
    torch.manual_seed(127)
    parent = args.parent.resolve(strict=True)
    tokenizer = args.tokenizer or parent.parent / "tokenizer"
    net = load_base(parent, BPETokenizer.load(str(tokenizer)))
    data = torch.load(args.data, weights_only=True, map_location="cpu", mmap=True)
    if not isinstance(data, dict) or not isinstance(data.get("stream"), torch.Tensor):
        cli.error("The data file must hold a stream tensor")
    stream = data["stream"].flatten(0, 1)
    try:
        val, pool, source = held_out(data, args.validation_rows)
    except ValueError as error:
        cli.error(str(error))
        return
    if args.offset + args.steps * args.rows > len(stream) or args.trial_rows > len(pool):
        cli.error(f"The stream holds {len(stream)} rows and the held-out pool {len(pool)}")
    if row_set(pool) & row_set(stream[args.offset:args.offset + args.steps * args.rows]):
        cli.error("Held-out trial rows appear among this run's training rows")
    memory = available_memory()
    refused = training_refusal(memory, parameter_bytes(net))
    if refused:
        cli.error(refused)
    existing = next(p for p in args.output.resolve().parents if p.exists())
    if shutil.disk_usage(existing).free < state_bytes(net) + RESERVE:
        cli.error("Insufficient free disk for the checkpoint at the current size")
    session = inherit(parent, args.patience, rows_digest(val), rows_digest(pool), len(pool), args.trial_rows,
                      conditions(args))
    trainer = Trainer(net, AdamW(args.lr))
    args.output.mkdir(parents=True, exist_ok=False)
    report: Record = dict(
        mode="language", parent_sha256=sha256(parent), tokenizer=tokenizer_hashes(tokenizer),
        stream_sha256=sha256(args.data), seed=127, steps=args.steps, rows=args.rows, lr=args.lr, offset=args.offset,
        interval=args.interval, trial_steps=args.trial_steps or args.patience * args.interval,
        validation_rows=args.validation_rows, trial_rows=args.trial_rows, heldout_source=source,
        replicas=args.replicas, calibration_replicas=args.calibration_replicas, max_looks=args.max_looks,
        split=args.split, min_gain=args.min_gain,
        optimizer=dict(asdict(trainer.settings), name="AdamW", schedule="constant",
                                               new_expert_moments="copied from the donor expert",
                                               router_moments="existing and donor rows copied; a router "
                                                              "created from a dense layer starts fresh"),
        memory=dict(available=memory, weights=parameter_bytes(net), gradients=parameter_bytes(net),
                    adamw_moments=2 * parameter_bytes(net), trial_snapshot=snapshot_bytes(net)),
        capacity=capacity(net), phase="Ready", complete=False)
    (args.output / "run.json").write_text(json.dumps(report, allow_nan=False, indent=2) + "\n")

    def publish(phase: str) -> None:
        report.update(session.record(), phase=phase, capacity=capacity(net))
        for path in (args.output / "metrics.json", args.status):
            if path:
                tmp = path.with_suffix(".tmp")
                tmp.write_text(json.dumps(report, allow_nan=False, indent=2) + "\n")
                tmp.replace(path)

    publish("Ready")
    if args.wait:
        input("Ready for recording\n")
    start = time.monotonic()
    probe = val[::4, :128]
    before = evaluate(net, val)
    result = run(trainer, stream, val, pool, probe, args, session, publish, args.output)
    publish("Saving checkpoint")
    report["distinct_experts"] = distinct_experts(net)
    needed, free = state_bytes(net) + RESERVE, shutil.disk_usage(args.output).free
    if free < needed:
        raise RuntimeError(f"Refusing to save: the checkpoint needs {needed / 2**30:.2f} GiB free disk, "
                           f"{free / 2**30:.2f} GiB available")
    path = args.output / "model.pt"
    torch.save(dict(config=vars(net.config), model_state_dict=net.state_dict()), path)
    shutil.copytree(tokenizer, args.output/"tokenizer")
    publish("Checking reload")
    saved = torch.load(path, map_location="cpu", weights_only=True, mmap=True)
    restored = load_base(path, BPETokenizer.load(str(args.output/"tokenizer")))
    check = reload_report(net, restored, saved["config"], saved["model_state_dict"], probe)
    report.update(check, model_sha256=sha256(path), seconds=time.monotonic()-start,
                  eligible=result["loss"] <= before["loss"] * 1.001 and result["accuracy"] >= before["accuracy"] - .001)
    if not check["reload_match"]:
        publish("Reload mismatch")
        raise RuntimeError(f"Reloaded checkpoint differs: {check}")
    report["complete"] = True
    publish("Training complete")
    print(report["capacity"], report["eligible"], report["seconds"])


if __name__ == "__main__":
    main()
