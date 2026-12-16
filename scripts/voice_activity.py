"""Local speech boundaries from mono 16 kHz PCM. Never opens a microphone or stores audio."""
from __future__ import annotations

import argparse
import json
import sys
import wave
from collections.abc import Iterable, Iterator
from importlib import import_module
from pathlib import Path
from typing import BinaryIO, Protocol


class Detector(Protocol):
    def is_speech(self, frame: bytes, sample_rate: int) -> bool: ...


FRAME_MS = 20
RATE = 16000
BYTES = RATE * FRAME_MS * 2 // 1000


def raw_frames(source: BinaryIO) -> Iterator[bytes]:
    while frame := source.read(BYTES):
        if len(frame) == BYTES:
            yield frame


def wav_frames(path: Path) -> Iterator[bytes]:
    with wave.open(str(path), "rb") as audio:
        if (audio.getframerate(), audio.getnchannels(), audio.getsampwidth()) != (RATE, 1, 2):
            raise ValueError("Use a 16 kHz, mono, signed 16-bit PCM WAV")
        while frame := audio.readframes(BYTES // 2):
            if len(frame) == BYTES:
                yield frame


def boundaries(frames: Iterable[bytes], detector: Detector) -> Iterator[tuple[str, int]]:
    active = False
    run = 0
    count = 0
    for count, frame in enumerate(frames, 1):
        if len(frame) != BYTES:
            raise ValueError("Expected exactly 20 milliseconds of audio")
        voice = detector.is_speech(frame, RATE)
        run = 0 if voice == active else run + 1
        if run >= (12 if active else 3):
            active = not active
            run = 0
            yield ("speech_start" if active else "speech_end"), count * FRAME_MS
    if active:
        yield "speech_end", count * FRAME_MS


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--wav", type=Path)
    source.add_argument("--stdin", action="store_true", help="Read signed little-endian PCM from standard input")
    parser.add_argument("--mode", type=int, choices=range(4), default=2)
    args = parser.parse_args()
    frames = wav_frames(args.wav) if args.wav else raw_frames(sys.stdin.buffer)
    detector = import_module("webrtcvad").Vad(args.mode)
    for event, at_ms in boundaries(frames, detector):
        print(json.dumps({"event": event, "at_ms": at_ms}), flush=True)


if __name__ == "__main__":
    main()
