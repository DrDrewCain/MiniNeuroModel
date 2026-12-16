"""Hear a recording with MiniMac's own ears, reply with the MiniMac language model, and optionally render the reply to an audio file."""
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import time
from pathlib import Path

import torch

from scripts.speech_stream import EARS, LANGUAGE_MODEL, as_dict, load_tokenizer
from scripts.voice_activity import BYTES, FRAME_MS, boundaries
from src.speech.audio import RATE, SAY, EnergyDetector, decode, pcm_bytes
from src.speech.ears import Listener, load_embedding, load_ears
from src.speech.text import normalise

ORIGINS = {
    "ears": "MiniMac's own ears: a small causal audio encoder scored against the frozen token embeddings of the "
            "MiniMac language model (checkpoints/ears-01)",
    "reply": "MiniMac language model (general-next-token-07, 35.71% next-token accuracy), greedy continuation",
    "voice": "the operating system's speech synthesizer (macOS say), not MiniMac",
}
TRAINED_ON = {
    "synthetic": "synthetic speech only (macOS voices, augmented)",
    "real": "real read speech only (LibriSpeech train-clean-100)",
    "mixed": "synthetic speech (macOS voices, augmented) mixed with real read speech (LibriSpeech train-clean-100)",
}
MOTION_RULE = ("speech may start a conversation but never robot motion; motion still needs the typed confirmation "
               "in the robot lab, and this program has no movement or command path")
VOICE = "Samantha"
LONGEST_SECONDS = 60


def labelled(transcript: str, reply: str, speech: list[dict[str, object]], spoken: str | None,
             trained_on: str = TRAINED_ON["synthetic"]) -> dict[str, object]:
    return {"speech": {"origin": "energy detector with the boundary rules of scripts/voice_activity.py",
                       "events": speech},
            "ears": {"origin": ORIGINS["ears"], "trained_on": trained_on, "transcript": transcript},
            "reply": {"origin": ORIGINS["reply"], "text": reply},
            "voice": {"origin": ORIGINS["voice"], "file": spoken},
            "robot_motion": {"started": False, "rule": MOTION_RULE}}


def speech_region(events: list[tuple[str, int]], total_ms: int, margin_ms: int = 300) -> tuple[int, int] | None:
    starts = [at for event, at in events if event == "speech_start"]
    ends = [at for event, at in events if event == "speech_end"]
    if not starts:
        return None
    first = max(0, starts[0] - margin_ms - 3 * FRAME_MS)
    last = min(total_ms, (ends[-1] if ends else total_ms) + margin_ms)
    return first, last


def render(text: str, destination: Path) -> None:
    spoken = text.lstrip("-").strip()
    subprocess.run([SAY, "-v", VOICE, "-o", str(destination), spoken], capture_output=True, timeout=120, check=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--wav", type=Path, required=True, help="Input recording (any format ffmpeg reads)")
    parser.add_argument("--speak", type=Path, help="Write the reply to this new audio file with the system voice")
    parser.add_argument("--ears", type=Path, default=EARS / "mixed/ears.pt")
    parser.add_argument("--language-model", type=Path, default=LANGUAGE_MODEL)
    parser.add_argument("--max-reply-tokens", type=int, default=32)
    args = parser.parse_args()
    if not args.wav.is_file():
        parser.error("--wav must name an existing recording file; this program never opens a microphone or device")
    recording = args.wav.resolve()
    if args.speak is not None and (args.speak.exists() or args.speak.suffix.lower() not in (".aiff", ".aif")):
        parser.error("--speak needs a new .aiff file")
    torch.set_num_threads(4)
    audio = decode(recording)
    if len(audio) > LONGEST_SECONDS * RATE:
        parser.error(f"Use a recording of {LONGEST_SECONDS} seconds or less")
    pcm = pcm_bytes(audio)
    frames = [pcm[i:i + BYTES] for i in range(0, len(pcm) - BYTES + 1, BYTES)]
    events = list(boundaries(frames, EnergyDetector()))
    tokenizer = load_tokenizer()
    embedding = load_embedding(args.language_model)
    model, saved = load_ears(args.ears, embedding)
    arm = str(as_dict(as_dict(saved.get("stream")).get("config")).get("arm"))
    region = speech_region(events, len(audio) * 1000 // RATE)
    transcript = ""
    elapsed = 0.0
    if region is not None:
        listener = Listener(model)
        heard = torch.from_numpy(audio[region[0] * RATE // 1000:region[1] * RATE // 1000])
        started = time.perf_counter()
        for piece in heard.split(RATE // 10):
            listener.push(piece)
        listener.finish()
        transcript = normalise(tokenizer.decode(listener.tokens()))
        elapsed = time.perf_counter() - started
    reply = ""
    if transcript:
        from src.speech.language import load_language
        from src.speech.language import reply as continue_text
        language = load_language(args.language_model, 8000)
        prompt = tokenizer.encode(transcript + "\n", add_special_tokens=False)
        newline = tokenizer.encode("\n", add_special_tokens=False)
        reply = tokenizer.decode(continue_text(language, prompt, 0, newline, args.max_reply_tokens)).strip()
    spoken = None
    if args.speak is not None and reply:
        render(reply, args.speak)
        spoken = str(args.speak)
    report = labelled(transcript, reply, [{"event": e, "at_ms": at} for e, at in events], spoken,
                      TRAINED_ON.get(arm, arm))
    report["input"] = {"file": str(recording), "sha256": hashlib.sha256(recording.read_bytes()).hexdigest(),
                       "seconds": round(len(audio) / RATE, 2)}
    report["ears"] = {**as_dict(report["ears"]), "checkpoint": str(args.ears), "arm": arm,
                      "parameters": model.parameter_count(), "streaming_chunk_ms": 100,
                      "real_time_factor": elapsed / max(1e-9, (region[1] - region[0]) / 1000) if region else None}
    print(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
