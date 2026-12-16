"""Measure MiniMac's ears: open-vocabulary word error rate on held-out synthetic speech, LibriSpeech, or a folder of NAME.wav and NAME.txt."""
from __future__ import annotations

import argparse
import json
import random
import time
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch

from scripts.speech_stream import (EARS, LANGUAGE_MODEL, ROOT, Codec, as_dict, as_float, held_out_texts,
                                   load_tokenizer, read_manifest, real_ready, real_split, speak_group, string_list)
from src.speech.audio import RATE, decode
from src.speech.corpus import Recording, librispeech
from src.speech.ears import Ears, Listener, greedy, load_embedding, load_ears, prefix_beam, transcribe_log_probs
from src.speech.text import ProtectedGuard, normalise
from src.speech.wer import corpus_errors, word_errors

AUDIO = (".wav", ".flac", ".mp3", ".m4a", ".ogg", ".aiff", ".aif", ".caf")
Scorer = Callable[[list[list[int]]], list[float]]


@dataclass(frozen=True)
class Clip:
    name: str
    reference: str
    samples: np.ndarray


def hypothesis(model: Ears, tokenizer: Codec, log_probs: torch.Tensor) -> str:
    return tokenizer.decode(greedy(log_probs, model.blank_id)).strip()


def score_clips(model: Ears, tokenizer: Codec, clips: Sequence[Clip]) -> dict[str, object]:
    pairs: list[tuple[str, str]] = []
    examples: list[dict[str, object]] = []
    started = time.perf_counter()
    for clip in clips:
        text = hypothesis(model, tokenizer, transcribe_log_probs(model, clip.samples))
        pairs.append((clip.reference, text))
        errors = word_errors(clip.reference, text)
        examples.append({"name": clip.name, "reference": normalise(clip.reference), "hypothesis": normalise(text),
                         "wer": errors.rate, "words": errors.words})
    elapsed = time.perf_counter() - started
    seconds = sum(len(c.samples) for c in clips) / RATE
    total = corpus_errors(pairs)
    return {"utterances": len(clips), **total.record(), "audio_seconds": round(seconds, 1),
            "real_time_factor_whole_utterance": elapsed / seconds if seconds else None, "examples": examples}


def folder_clips(folder: Path) -> tuple[list[Clip], list[str]]:
    clips: list[Clip] = []
    missing: list[str] = []
    for path in sorted(p for p in folder.iterdir() if p.suffix.lower() in AUDIO):
        transcript = path.with_suffix(".txt")
        if not transcript.exists():
            missing.append(path.name)
            continue
        clips.append(Clip(path.stem, transcript.read_text().strip(), decode(path)))
    return clips, missing


def evaluate_folder(folder: Path, model: Ears, tokenizer: Codec) -> dict[str, object]:
    clips, missing = folder_clips(folder)
    return {"folder": str(folder), **score_clips(model, tokenizer, clips), "missing_transcripts": missing}


def decode_recordings(recordings: Sequence[Recording], workers: int) -> list[Clip]:
    with ThreadPoolExecutor(max_workers=workers) as pool:
        audio = list(pool.map(lambda r: decode(r.path), recordings))
    return [Clip(r.id, r.text, samples) for r, samples in zip(recordings, audio)]


def synthetic_clips(sentences: Sequence[str], voices: Sequence[str], label: str, workers: int,
                    group: int = 6) -> list[Clip]:
    rng = random.Random(f"eval:{label}")
    jobs = [(i, list(sentences[i:i + group]), rng.choice(list(voices)), rng.randint(150, 210))
            for i in range(0, len(sentences), group)]
    with ThreadPoolExecutor(max_workers=workers) as pool:
        audio = list(pool.map(lambda job: speak_group(job[1], job[2], job[3]), jobs))
    return [Clip(f"{label}-{start + k:04d}-{voice}-{rate}", text, samples)
            for (start, texts, voice, rate), pieces in zip(jobs, audio)
            for k, (text, samples) in enumerate(zip(texts, pieces)) if samples is not None]


def subset(clips: Sequence[Clip], count: int, label: str) -> list[Clip]:
    if count <= 0 or count >= len(clips):
        return list(clips)
    chosen = sorted(random.Random(f"subset:{label}").sample(range(len(clips)), count))
    return [clips[i] for i in chosen]


def candidates(model: Ears, clips: Sequence[Clip], beam: int) -> list[list[tuple[list[int], float]]]:
    return [prefix_beam(transcribe_log_probs(model, clip.samples), model.blank_id, beam=beam) for clip in clips]


def language_scores(scorer: Scorer, nbest: Sequence[Sequence[tuple[list[int], float]]]) -> list[list[float]]:
    return [scorer([tokens for tokens, _ in options]) if options else [] for options in nbest]


def choose(options: Sequence[tuple[list[int], float]], lm: Sequence[float], tokenizer: Codec, alpha: float,
           beta: float) -> list[int]:
    if not options:
        return []
    scored = [(acoustic + alpha * language + beta * len(tokenizer.decode(tokens).split()), tokens)
              for (tokens, acoustic), language in zip(options, lm)]
    return max(scored, key=lambda item: item[0])[1]


def rescored_wer(clips: Sequence[Clip], nbest: Sequence[Sequence[tuple[list[int], float]]],
                 lm: Sequence[Sequence[float]], tokenizer: Codec, alpha: float, beta: float) -> float:
    pairs = [(clip.reference, tokenizer.decode(choose(options, scores, tokenizer, alpha, beta)))
             for clip, options, scores in zip(clips, nbest, lm)]
    return corpus_errors(pairs).rate


def rescore_report(model: Ears, tokenizer: Codec, clips: Sequence[Clip], scorer: Scorer, alpha: float, beta: float,
                   beam: int) -> dict[str, object]:
    started = time.perf_counter()
    greedy_pairs: list[tuple[str, str]] = []
    nbest: list[list[tuple[list[int], float]]] = []
    for clip in clips:
        log_probs = transcribe_log_probs(model, clip.samples)
        greedy_pairs.append((clip.reference, hypothesis(model, tokenizer, log_probs)))
        nbest.append(prefix_beam(log_probs, model.blank_id, beam=beam))
    lm = language_scores(scorer, nbest)
    beam_pairs = [(c.reference, tokenizer.decode(options[0][0]) if options else "") for c, options in zip(clips, nbest)]
    fused_pairs = [(c.reference, tokenizer.decode(choose(options, scores, tokenizer, alpha, beta)))
                   for c, options, scores in zip(clips, nbest, lm)]
    examples = [{"name": c.name, "reference": normalise(c.reference), "greedy": normalise(g[1]),
                 "beam": normalise(b[1]), "beam_with_language_model": normalise(f[1])}
                for c, g, b, f in zip(clips, greedy_pairs, beam_pairs, fused_pairs)]
    return {"utterances": len(clips), "beam": beam, "alpha": alpha, "beta": beta,
            "greedy": corpus_errors(greedy_pairs).record(), "beam_without_language_model": corpus_errors(beam_pairs).record(),
            "beam_with_language_model": corpus_errors(fused_pairs).record(),
            "seconds": round(time.perf_counter() - started, 1), "examples": examples}


def tune(model: Ears, tokenizer: Codec, clips: Sequence[Clip], scorer: Scorer, beam: int) -> dict[str, object]:
    nbest = candidates(model, clips, beam)
    lm = language_scores(scorer, nbest)
    grid = [(alpha, beta) for alpha in (0.0, 0.05, 0.1, 0.2, 0.3, 0.5, 0.7, 1.0)
            for beta in (-1.0, 0.0, 0.5, 1.0, 2.0, 3.0)]
    table = [{"alpha": a, "beta": b, "wer": rescored_wer(clips, nbest, lm, tokenizer, a, b)} for a, b in grid]
    best = min(table, key=lambda row: (as_float(row["wer"]), as_float(row["alpha"])))
    return {"utterances": len(clips), "beam": beam, "best": best, "grid": table}


def streaming_rtf(model: Ears, clips: Sequence[Clip], chunk_ms: int = 100) -> dict[str, float]:
    if not clips:
        return {}
    samples = 0
    started = time.perf_counter()
    for clip in clips:
        listener = Listener(model)
        audio = torch.from_numpy(clip.samples)
        for piece in audio.split(RATE * chunk_ms // 1000):
            listener.push(piece)
        listener.finish()
        listener.tokens()
        samples += len(clip.samples)
    elapsed = time.perf_counter() - started
    return {"chunk_ms": chunk_ms, "audio_seconds": samples / RATE, "elapsed_seconds": elapsed,
            "real_time_factor": elapsed / (samples / RATE), "threads": torch.get_num_threads()}


def language_scorer(path: Path, tokenizer: Codec) -> Scorer:
    from src.speech.language import load_language, sequence_logprobs
    model = load_language(path, 8000)

    def score(sequences: list[list[int]]) -> list[float]:
        scores: list[float] = sequence_logprobs(model, sequences, 0)
        return scores
    return score


def untouched(sentences: Sequence[str], train: Sequence[str]) -> list[str]:
    guard = ProtectedGuard(train)
    short = {spoken for spoken in (normalise(text) for text in train)
             if guard.shortest <= len(spoken.split()) < guard.width}

    def holds_short(sentence: str) -> bool:
        words = normalise(sentence).split()
        return any(" ".join(words[i:i + size]) in short
                   for size in range(guard.shortest, guard.width) for i in range(len(words) - size + 1))

    return [sentence for sentence in sentences if not guard.blocks(sentence) and not holds_short(sentence)]


def fresh(sentences: Sequence[str], manifest: dict[str, object]) -> list[str]:
    train = (ROOT / str(as_dict(manifest["sentences"])["train_file"])).read_text().splitlines()
    return untouched(sentences, train)


def tuned_weights(path: Path, ears: Sequence[Path]) -> list[tuple[float, float]]:
    entries = as_dict(json.loads(path.read_text())).get("tuning")
    if not isinstance(entries, list):
        raise ValueError(f"{path} holds no tuning list")
    found: dict[Path, tuple[float, float]] = {}
    for entry in entries:
        record = as_dict(entry)
        best = as_dict(record["best"])
        found[Path(str(as_dict(record["model"])["ears"])).resolve()] = (as_float(best["alpha"]),
                                                                       as_float(best["beta"]))
    missing = [str(p) for p in ears if p.resolve() not in found]
    if missing:
        raise ValueError(f"{path} holds no weights tuned for {', '.join(missing)}")
    return [found[p.resolve()] for p in ears]


def describe(path: Path, model: Ears, saved: dict[str, object]) -> dict[str, object]:
    stream = as_dict(saved.get("stream"))
    return {"ears": str(path), "parameters": model.parameter_count(), "step": stream.get("step"),
            "arm": as_dict(stream.get("config")).get("arm"), "totals": stream.get("totals")}


def strip_examples(section: object) -> object:
    if isinstance(section, list):
        return [strip_examples(value) for value in section]
    if not isinstance(section, dict):
        return section
    return {k: strip_examples(v) for k, v in section.items() if k not in ("examples", "grid")}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ears", type=Path, nargs="+", default=[EARS / "mixed/ears.pt"],
                        help="One or more ears checkpoints; each is tuned or rescored with its own weights")
    parser.add_argument("--language-model", type=Path, default=LANGUAGE_MODEL)
    parser.add_argument("--manifest", type=Path, default=EARS / "manifest.json")
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--folder", type=Path, help="Folder of NAME.wav (or other audio) with NAME.txt transcripts")
    source.add_argument("--librispeech", type=Path, help="A LibriSpeech split such as dev-clean")
    source.add_argument("--synthetic", choices=("train-voices", "heldout-voices"))
    source.add_argument("--human-validation", type=int, help="Seeded subset of the held-out training speakers")
    source.add_argument("--tune", action="store_true", help="Tune rescoring weights on the dev sentences and "
                                                            "human-validation speakers only")
    parser.add_argument("--rescore", type=Path, help="Weights file written by --tune")
    parser.add_argument("--subset", type=int, default=0, help="Fixed seeded subset size for rescoring")
    parser.add_argument("--limit", type=int, default=0, help="Fixed seeded subset size for the whole evaluation")
    parser.add_argument("--beam", type=int, default=8)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if not 1 <= args.threads <= 4 or not 1 <= args.workers <= 4:
        parser.error("Use at most 4 torch threads and 4 workers")
    if args.output.exists():
        parser.error(f"{args.output} exists; choose a new report file")
    if args.rescore is not None and args.human_validation is not None:
        parser.error("Rescoring weights were tuned on the human-validation speakers; report rescoring elsewhere")
    torch.set_num_threads(args.threads)
    tokenizer = load_tokenizer()
    embedding = load_embedding(args.language_model)
    loaded = [(path, *load_ears(path, embedding)) for path in args.ears]
    model = loaded[0][1]
    report: dict[str, object] = {"normalisation": "lower-case, accents folded, apostrophes kept inside words, "
                                                  "all other punctuation removed, identical on both sides",
                                 "threads": args.threads}
    manifest = read_manifest(args.manifest)
    voices = as_dict(manifest["voices"])
    seed = int(str(manifest["seed"]))
    if args.tune:
        dev = fresh(held_out_texts(manifest, "dev"), manifest)[:60]
        clips = synthetic_clips(dev, string_list(voices["train"]), "dev", args.workers)
        folder = real_ready()
        if folder is not None:
            _, validation = real_split(folder, seed)
            people = subset([Clip(r.id, r.text, np.zeros(0, dtype=np.float32)) for r in validation], 60, "tune")
            chosen = {c.name for c in people}
            clips += decode_recordings([r for r in validation if r.id in chosen], args.workers)
        scorer = language_scorer(args.language_model, tokenizer)
        report["tuning"] = [{"model": describe(path, ears, saved), **tune(ears, tokenizer, clips, scorer, args.beam)}
                            for path, ears, saved in loaded]
    else:
        if args.folder is not None:
            clips, missing = folder_clips(args.folder)
            clips = subset(clips, args.limit, "limit")
            report["missing_transcripts"] = missing
            report["set"] = f"folder {args.folder}"
        elif args.librispeech is not None:
            recordings = librispeech(args.librispeech)
            placeholders = [Clip(r.id, r.text, np.zeros(0, dtype=np.float32)) for r in recordings]
            chosen = {c.name for c in subset(placeholders, args.limit, "librispeech")}
            clips = decode_recordings([r for r in recordings if r.id in chosen], args.workers)
            report["set"] = f"LibriSpeech {args.librispeech.name}"
        elif args.human_validation is not None:
            folder = real_ready()
            if folder is None:
                parser.error("train-clean-100 is not available")
            _, validation = real_split(folder, seed)
            placeholders = [Clip(r.id, r.text, np.zeros(0, dtype=np.float32)) for r in validation]
            chosen = {c.name for c in subset(placeholders, args.human_validation, "human-validation")}
            clips = decode_recordings([r for r in validation if r.id in chosen], args.workers)
            report["set"] = "human validation: held-out train-clean-100 speakers " + ", ".join(
                sorted({r.speaker for r in validation}))
        else:
            label = str(args.synthetic)
            held = string_list(voices["train" if label == "train-voices" else "held_out"])
            test = held_out_texts(manifest, "test")
            kept = fresh(test, manifest)
            report["excluded_near_duplicates_of_training"] = [t for t in test if t not in kept]
            clips = synthetic_clips(kept, held, label, args.workers)
            report["set"] = f"held-out sentences in {'training' if label == 'train-voices' else 'held-out'} voices"
            report["voices"] = held
        report["models"] = [{**describe(path, ears, saved), "greedy": score_clips(ears, tokenizer, clips)}
                            for path, ears, saved in loaded]
        report["streaming"] = streaming_rtf(model, subset(clips, 40, "rtf"))
        if args.rescore is not None:
            weights = tuned_weights(args.rescore, args.ears)
            scorer = language_scorer(args.language_model, tokenizer)
            rescored = subset(clips, args.subset, "rescore")
            report["rescoring"] = [{**describe(path, ears, saved),
                                    **rescore_report(ears, tokenizer, rescored, scorer, alpha, beta, args.beam)}
                                   for (path, ears, saved), (alpha, beta) in zip(loaded, weights)]
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=1) + "\n")
    print(json.dumps(strip_examples(report), indent=1))


if __name__ == "__main__":
    main()
