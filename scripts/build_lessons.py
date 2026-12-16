"""Build the checked lesson slice, the matched control and lesson streams, and the fixed held-out exam."""
from __future__ import annotations

import argparse
import hashlib
import json
from collections import Counter
from collections.abc import Iterator
from pathlib import Path
from random import Random

import torch

from scripts.fit_recall import samples
from scripts.language_runtime import tokenizer_hashes
from scripts.prepare_fresh import Guard, prior_rows, protected_text, screen, token_bytes
from scripts.prepare_stream import prose_test
from scripts.refine_local import BPETokenizer, protected_windows, sha256
from scripts.robot_data import ROOT
from scripts.robot_lab import load_model
from src.teach.bank import Bank, load
from src.teach.exam import Item
from src.teach.exam import build as build_exam
from src.teach.exam import candidate_ids, item_from, item_record, verify
from src.teach.facts import UNREACHABLE
from src.teach.lessons import Lesson, Plan, check, complete, lesson_from, lesson_record, packed_lessons
from src.teach.scene import EXAM_SEEDS, TRAIN_SEEDS, Observation, observations
from src.teach.stream import ROW, STORED_ROWS, Packed, arms, per_step, write_stream
from src.teach.transcript import PERSON, ROBOT, state_line

BANK_FILES = ("train/questions-a.json", "train/questions-b.json", "train/answers.json", "exam/questions.json",
              "exam/answers.json")
WIDE = "validation_wide"


def digest(content: object) -> str:
    return hashlib.sha256(json.dumps(content, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def write_json(path: Path, content: object) -> None:
    with path.open("x", encoding="utf-8") as out:
        out.write(json.dumps(content, indent=2, allow_nan=False) + "\n")


def bank_hashes(root: Path) -> dict[str, str]:
    return {name: sha256(root / name) for name in BANK_FILES}


def state_tokens(tok: BPETokenizer, pool: list[Observation]) -> dict[str, float | int | str]:
    counts = [(len(tok.encode(state_line(o.state))), state_line(o.state)) for o in pool]
    longest = max(counts)
    return {"scenes": len(counts), "mean": sum(c for c, _ in counts) / len(counts), "max": longest[0],
            "longest": longest[1], "over_32": sum(c > 32 for c, _ in counts)}


def guard_for(root: Path, tok: BPETokenizer, stream: Path) -> tuple[Guard, dict[str, int]]:
    groups = samples(root, tok)
    groups["new_prose"] = prose_test(root, tok)
    wide: dict[str, torch.Tensor] = torch.load(stream / "batches.pt", weights_only=True, map_location="cpu")[WIDE]
    table = token_bytes(tok)
    protected = [rows for group in groups.values() for rows in group.values()] + list(wide.values())
    guard = Guard(protected_windows(protected), protected_text(root, protected, table), table)
    expected = json.loads((stream / "manifest.json").read_text())["protected"]
    counts = {"token_windows": len(guard.windows), "word_spans": len(guard.shingles)}
    if counts != {k: expected[k] for k in counts}:
        raise ValueError(f"Rebuilt guard {counts} differs from the stream builder's {expected}")
    return guard, counts


def lesson_rows(source: Iterator[Packed], needed: int, guard: Guard, seen: set[bytes]) -> tuple[list[Packed], dict[str, int]]:
    accepted: list[Packed] = []
    audit: Counter[str] = Counter()
    while len(accepted) < needed:
        batch = [next(source) for _ in range(needed - len(accepted))]
        rows = torch.stack([packed.row for packed in batch])
        kept, report = screen(rows, guard, seen)
        audit.update(report)
        survivors = {row.numpy().tobytes() for row in kept}
        accepted.extend(packed for packed in batch if packed.row.numpy().tobytes() in survivors)
    return accepted, dict(audit)


def build_lessons(args: argparse.Namespace, tok: BPETokenizer, training: Bank, pool: list[Observation]) -> None:
    out: Path = args.output
    count = per_step(args.lesson_share)
    needed = -(-args.lesson_tokens // (ROW - 1))
    needed += -needed % count
    steps = needed // count
    print("Building", needed, "lesson rows for", steps, "steps", flush=True)
    seen, prior = prior_rows(args.prior)
    guard, guard_counts = guard_for(args.data_root, tok, args.stream)
    made: dict[str, Lesson] = {}
    plan = Plan(args.multi_share, args.spoken_share)

    def encode(text: str) -> list[int]:
        return tok.encode(text, add_special_tokens=True)

    source = packed_lessons(pool, training, Random(args.seed), plan, encode, tok.decode, made)
    rows, audit = lesson_rows(source, needed, guard, seen)
    used = [piece for packed in rows for piece in packed.pieces]
    ids = list(dict.fromkeys(piece.lesson for piece in used))
    records = [lesson_record(made[i], len(encode(made[i].text))) for i in ids]
    in_rows = [item for piece in used
               for item in complete(made[piece.lesson], tok.decode(encode(made[piece.lesson].text)[:piece.tokens]))]
    problems = [problem for record in records for problem in check(lesson_from(record), training, TRAIN_SEEDS)]
    if problems:
        raise ValueError(f"{len(problems)} lessons failed the checker: {problems[:5]}")
    data = torch.load(args.stream / "batches.pt", weights_only=True, map_location="cpu")
    flat = data["stream"].reshape(-1, ROW)
    first = len(flat) - steps * STORED_ROWS
    general = flat[first:].clone()
    lessons_tensor = torch.stack([packed.row for packed in rows])
    control, taught, places = arms(general, lessons_tensor, count)
    text_path, records_path = out / "lessons.txt", out / "lessons.jsonl"
    with text_path.open("x", encoding="utf-8") as handle:
        handle.write("\n\n".join(made[i].text for i in ids) + "\n")
    with records_path.open("x", encoding="utf-8") as handle:
        handle.writelines(json.dumps(record, allow_nan=False) + "\n" for record in records)
    exchanges = [e for i in ids for e in made[i].exchanges]
    pieces = {piece.lesson: piece for piece in used}
    row_index = [{"step": step, "row": place, "index": step * STORED_ROWS + place,
                  "lessons": [vars(p) for p in rows[step * count + j].pieces]}
                 for step in range(steps) for j, place in enumerate(places)]
    stream_sha = json.loads((args.stream / "manifest.json").read_text())["sha256"]
    common = {"steps": steps, "rows_per_step": STORED_ROWS, "targets": steps * STORED_ROWS * (ROW - 1),
              "parent_stream": {"path": str(args.stream), "sha256": stream_sha,
                                "general_rows": f"flattened rows {first}..{len(flat) - 1} of {len(flat)} "
                                                f"(steps {first // STORED_ROWS}..{len(flat) // STORED_ROWS - 1})"},
              "validation": "stream-08 validation and validation_wide rows, unchanged"}
    for name, tensor in (("stream-control", control), ("stream-lessons", taught)):
        layout = ({"lesson_share": 0.0, "lesson_rows": []} if name == "stream-control" else
                  {"lesson_share": args.lesson_share, "lesson_slots_per_step": list(places), "lesson_rows": row_index})
        write_stream(out / name, tensor, data["validation"], data[WIDE], {**common, **layout})
    manifest = {
        "seed": args.seed, "train_seeds": [args.train_start, args.train_start + args.train_seeds - 1],
        "exam_seeds": [EXAM_SEEDS.start, EXAM_SEEDS.stop - 1], "pool_scenes": len(pool),
        "format": {"person": PERSON, "robot": ROBOT, "state_tokens": state_tokens(tok, pool)},
        "lessons": len(ids), "exchanges": len(exchanges),
        "multi_exchange_lessons": sum(len(made[i].exchanges) > 1 for i in ids),
        "spoken_person_lines": sum(e.spoken for e in exchanges),
        "truncated_lessons": sum(not p.whole for p in pieces.values()),
        "lesson_rows": needed, "lesson_tokens_in_rows": needed * ROW,
        "lesson_tokens_full": sum(len(encode(made[i].text)) for i in ids),
        "per_intent": dict(Counter(e.intent for e in exchanges)),
        "per_condition": dict(Counter(f"{e.intent}/{e.condition}" for e in exchanges)),
        "exchanges_complete_in_rows": len(in_rows),
        "per_condition_complete_in_rows": dict(Counter(f"{e.intent}/{e.condition}" for e in in_rows)),
        "unreachable": {f"{k[0]}/{k[1]}": v for k, v in UNREACHABLE.items()},
        "checker": {"lessons": len(records), "problems": 0},
        "screening": {**audit, "guard": guard_counts, "prior_streams": prior},
        "hashes": {"lessons.txt": sha256(text_path), "lessons.jsonl": sha256(records_path),
                   "bank": bank_hashes(args.bank), "sonar": sha256(args.sonar),
                   "tokenizer": tokenizer_hashes(args.tokenizer)},
        "streams": {"stream-control": sha256(out / "stream-control/batches.pt"),
                    "stream-lessons": sha256(out / "stream-lessons/batches.pt")},
    }
    write_json(out / "manifest.json", manifest)
    print(json.dumps({k: manifest[k] for k in ("lessons", "exchanges", "exchanges_complete_in_rows", "lesson_rows",
                                              "per_condition_complete_in_rows")}), flush=True)


def joint_tokens(tok: BPETokenizer, built: list[Item]) -> int:
    eos = tok.eos_token_id
    if eos is None:
        raise ValueError("The tokenizer needs an end-of-text token")
    checked = 0
    for item in built:
        for before in (item.prompt, item.blank_prompt):
            for candidate in item.candidates:
                candidate_ids(tok.encode, before, candidate.text, eos)
                checked += 1
    return checked


def build_exam_file(args: argparse.Namespace, exam_bank: Bank, model_path: Path, tok: BPETokenizer) -> None:
    seeds = range(EXAM_SEEDS.start, EXAM_SEEDS.start + args.exam_seeds)
    model = load_model(model_path)
    pool = observations(model, seeds)
    built, shortfall = build_exam(pool, exam_bank, Random(args.seed + 1), args.per_intent)
    problems = [p for item in built for p in verify(item)]
    records = [item_record(item) for item in built]
    restored = [item_from(json.loads(json.dumps(record))) for record in records]
    if problems or restored != built:
        raise ValueError(f"Exam failed verification: {problems[:5]}")
    pairs = joint_tokens(tok, built)
    content = {"seeds": [seeds.start, seeds.stop - 1], "items": records, "shortfall": shortfall,
               "per_intent": dict(Counter(item.asked.intent for item in built)),
               "per_condition": dict(Counter(f"{i.asked.intent}/{i.asked.condition}" for i in built)),
               "candidates": dict(Counter(f"{i.asked.intent}:{len(i.candidates)}" for i in built)),
               "spoken_questions": sum(item.asked.spoken for item in built), "joint_tokenisation_checked": pairs,
               "state_tokens": state_tokens(tok, pool),
               "pool_scenes": len(pool), "bank": bank_hashes(args.bank), "sonar": sha256(model_path),
               "tokenizer": tokenizer_hashes(args.tokenizer), "items_sha256": digest(records)}
    write_json(args.output / "exam.json", content)
    print("Exam items", len(built), "shortfall", shortfall, flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, default=Path.home() / "Custom_ML_Agent/data")
    parser.add_argument("--bank", type=Path, default=Path("data/lessons-01/bank"))
    parser.add_argument("--output", type=Path, default=Path("data/lessons-01"))
    parser.add_argument("--stream", type=Path, default=Path("data/stream-08"))
    parser.add_argument("--prior", type=Path, nargs="+",
                        default=[Path("data/stream-06"), Path("data/stream-07"), Path("data/stream-08")])
    parser.add_argument("--sonar", type=Path, default=ROOT / "sonar-weights.json")
    parser.add_argument("--part", choices=("lessons", "exam", "all"), default="all")
    parser.add_argument("--seed", type=int, default=101)
    parser.add_argument("--train-start", type=int, default=TRAIN_SEEDS.start)
    parser.add_argument("--train-seeds", type=int, default=120)
    parser.add_argument("--exam-seeds", type=int, default=260)
    parser.add_argument("--per-intent", type=int, default=48)
    parser.add_argument("--lesson-tokens", type=int, default=20000)
    parser.add_argument("--lesson-share", type=float, default=.25)
    parser.add_argument("--multi-share", type=float, default=.4)
    parser.add_argument("--spoken-share", type=float, default=.3)
    args = parser.parse_args()
    args.tokenizer = args.data_root / "tokenizers/wikitext_8k_byte_level"
    train = range(args.train_start, args.train_start + args.train_seeds)
    if train.start not in TRAIN_SEEDS or train.stop - 1 not in TRAIN_SEEDS or not 1 <= args.exam_seeds <= len(EXAM_SEEDS):
        parser.error("Training seeds must start at 300000 or above and exam seeds must stay within 2000-2999")
    torch.set_num_threads(4)
    training, exam_bank, report = load(args.bank)
    args.output.mkdir(parents=True, exist_ok=True)
    report_path = args.output / "bank-report.json"
    if not report_path.exists():
        write_json(report_path, {**report.summary(), "hashes": bank_hashes(args.bank)})
    tok = BPETokenizer.load(str(args.tokenizer))
    if args.part in ("exam", "all"):
        build_exam_file(args, exam_bank, args.sonar, tok)
    if args.part in ("lessons", "all"):
        pool = observations(load_model(args.sonar), train)
        print("Training scenes", len(pool), flush=True)
        build_lessons(args, tok, training, pool)


if __name__ == "__main__":
    main()
