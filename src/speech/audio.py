"""Audio for MiniMac's ears: file decoding, synthesis to temporary files, augmentation, log-mel features, energy voice activity."""
from __future__ import annotations

import math
import random
import subprocess
import tempfile
import wave
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import numpy as np
import torch

RATE = 16000
WINDOW = 400
HOP = 160
FFT = 512
MELS = 80
FFMPEG = "/opt/homebrew/bin/ffmpeg"
SAY = "/usr/bin/say"
PAUSE_MS = 1200


def from_pcm(raw: bytes) -> np.ndarray:
    samples: np.ndarray = (np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0).astype(np.float32)
    return samples


def pcm_bytes(samples: np.ndarray) -> bytes:
    raw: bytes = (np.clip(samples, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()
    return raw


def decode(path: Path, ffmpeg: str = FFMPEG, timeout: float = 60.0) -> np.ndarray:
    command = [ffmpeg, "-nostdin", "-loglevel", "error", "-i", str(path), "-f", "s16le", "-ac", "1",
               "-ar", str(RATE), "-"]
    result = subprocess.run(command, capture_output=True, timeout=timeout, check=True)
    return from_pcm(result.stdout)


def read_wav16(path: Path) -> np.ndarray:
    with wave.open(str(path), "rb") as audio:
        if (audio.getframerate(), audio.getnchannels(), audio.getsampwidth()) != (RATE, 1, 2):
            raise ValueError("Expected 16 kHz mono 16-bit PCM")
        return from_pcm(audio.readframes(audio.getnframes()))


def synthesize(text: str, voice: str, rate: int, folder: Path | None = None, timeout: float = 30.0) -> np.ndarray:
    spoken = text.lstrip("-").strip()
    if not spoken:
        raise ValueError("Nothing to say")
    with tempfile.TemporaryDirectory(dir=folder) as scratch:
        target = Path(scratch) / "utterance.wav"
        command = [SAY, "-v", voice, "-r", str(rate), "-o", str(target), "--file-format=WAVE",
                   f"--data-format=LEI16@{RATE}", spoken]
        subprocess.run(command, capture_output=True, timeout=timeout, check=True)
        samples = read_wav16(target)
        target.unlink()
    return samples


def frame_levels(samples: np.ndarray, hop: int = HOP) -> np.ndarray:
    count = len(samples) // hop
    framed = samples[:count * hop].astype(np.float64).reshape(count, hop)
    levels: np.ndarray = np.asarray(np.sqrt(np.mean(framed ** 2, axis=1)), dtype=np.float64)
    return levels


def silent_runs(samples: np.ndarray, hop: int = HOP) -> list[tuple[int, int]]:
    levels = frame_levels(samples, hop)
    if not len(levels):
        return []
    quiet = levels < max(1e-4, 0.02 * float(np.percentile(levels, 95)))
    runs: list[tuple[int, int]] = []
    start = -1
    for index, silent in enumerate(quiet.tolist()):
        if silent and start < 0:
            start = index
        elif not silent and start >= 0:
            runs.append((start, index))
            start = -1
    if start >= 0:
        runs.append((start, len(quiet)))
    return runs


def trim(samples: np.ndarray, margin: float = 0.1, hop: int = HOP) -> np.ndarray:
    levels = frame_levels(samples, hop)
    if not len(levels):
        return samples
    loud = np.flatnonzero(levels >= max(1e-4, 0.02 * float(np.percentile(levels, 95))))
    if not len(loud):
        return samples
    keep = int(margin * RATE)
    return samples[max(0, int(loud[0]) * hop - keep):min(len(samples), (int(loud[-1]) + 1) * hop + keep)]


def split_on_pauses(samples: np.ndarray, count: int, shortest: float = 0.9, hop: int = HOP) -> list[np.ndarray]:
    if count == 1:
        return [trim(samples)]
    total = len(samples) // hop
    inner = [(a, b) for a, b in silent_runs(samples, hop) if a > 0 and b < total and (b - a) * hop >= shortest * RATE]
    if len(inner) != count - 1:
        raise ValueError(f"Found {len(inner)} sentence pauses for {count} sentences")
    cuts = [0, *[(a + b) // 2 * hop for a, b in inner], len(samples)]
    return [trim(samples[cuts[i]:cuts[i + 1]]) for i in range(count)]


def plausible(samples: np.ndarray, text: str, rate: int) -> bool:
    expected = len(text.split()) / (rate / 60.0)
    return 0.3 * expected <= len(samples) / RATE <= 3.0 * expected + 1.0


def synthesize_many(texts: list[str], voice: str, rate: int, folder: Path | None = None,
                    timeout: float = 90.0) -> list[np.ndarray]:
    spoken = [text.lstrip("-").strip() for text in texts]
    joined = f" [[slnc {PAUSE_MS}]] ".join(spoken)
    pieces = split_on_pauses(synthesize(joined, voice, rate, folder, timeout), len(spoken))
    if not all(plausible(piece, text, rate) for piece, text in zip(pieces, spoken)):
        raise ValueError("A split sentence has an implausible duration")
    return pieces


@dataclass(frozen=True)
class Augment:
    speed: float = 1.0
    rt60: float = 0.0
    wet: float = 0.0
    highpass: float = 0.0
    lowpass: float = 0.0
    snr_db: float | None = None
    colour: str = "white"
    gain_db: float = 0.0
    lead: float = 0.0


def draw_augment(rng: random.Random, strength: float) -> Augment:
    if strength <= 0:
        return Augment()
    speed = rng.uniform(0.9, 1.1) if rng.random() < 0.8 * strength else 1.0
    reverb = rng.random() < 0.4 * strength
    band = rng.random() < 0.35 * strength
    noisy = rng.random() < 0.7 * strength
    return Augment(speed=round(speed, 4),
                   rt60=round(rng.uniform(0.15, 0.7), 3) if reverb else 0.0,
                   wet=round(rng.uniform(0.2, 0.7), 3) if reverb else 0.0,
                   highpass=round(rng.uniform(60, 350), 1) if band else 0.0,
                   lowpass=round(rng.uniform(2800, 7200), 1) if band else 0.0,
                   snr_db=round(rng.uniform(0.0, 30.0), 2) if noisy else None,
                   colour=rng.choice(("white", "pink", "brown")),
                   gain_db=round(rng.uniform(-20.0, 6.0), 2) if rng.random() < 0.8 * strength else 0.0,
                   lead=round(rng.uniform(0.0, 0.5), 3) if rng.random() < 0.7 * strength else 0.0)


def coloured_noise(length: int, colour: str, rng: np.random.Generator) -> np.ndarray:
    white: np.ndarray = np.asarray(rng.standard_normal(length), dtype=np.float64)
    if colour == "white" or length < 4:
        return white
    spectrum = np.fft.rfft(white)
    freqs = np.fft.rfftfreq(length)
    freqs[0] = freqs[1]
    spectrum = spectrum / (np.sqrt(freqs) if colour == "pink" else freqs)
    shaped = np.asarray(np.fft.irfft(spectrum, n=length), dtype=np.float64)
    scaled: np.ndarray = np.asarray(shaped / (float(shaped.std()) + 1e-12), dtype=np.float64)
    return scaled


def resample(audio: np.ndarray, length: int) -> np.ndarray:
    spectrum = np.fft.rfft(audio)
    bins = length // 2 + 1
    fitted = np.zeros(bins, dtype=np.complex128)
    keep = min(bins, len(spectrum))
    fitted[:keep] = spectrum[:keep]
    resampled: np.ndarray = np.asarray(np.fft.irfft(fitted, n=length) * (length / len(audio)), dtype=np.float64)
    return resampled


def convolve(audio: np.ndarray, response: np.ndarray) -> np.ndarray:
    size = len(audio) + len(response) - 1
    product = np.fft.rfft(audio, n=size) * np.fft.rfft(response, n=size)
    convolved: np.ndarray = np.asarray(np.fft.irfft(product, n=size)[:len(audio)], dtype=np.float64)
    return convolved


def band_limit(audio: np.ndarray, low: float, high: float) -> np.ndarray:
    freqs = np.fft.rfftfreq(len(audio), 1.0 / RATE)
    gain = 1.0 / np.sqrt(1.0 + (freqs / high) ** 8)
    gain = gain * (1.0 - 1.0 / np.sqrt(1.0 + (freqs / max(low, 1.0)) ** 8))
    limited: np.ndarray = np.asarray(np.fft.irfft(np.fft.rfft(audio) * gain, n=len(audio)), dtype=np.float64)
    return limited


def rms(samples: np.ndarray) -> float:
    return float(np.sqrt(np.mean(np.square(samples.astype(np.float64))) + 1e-12))


def apply_augment(samples: np.ndarray, augment: Augment, seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    audio = samples.astype(np.float64)
    if augment.speed != 1.0 and len(audio) > 1:
        audio = resample(audio, max(2, round(len(audio) / augment.speed)))
    if augment.lead > 0:
        audio = np.concatenate([np.zeros(int(augment.lead * RATE)), audio])
    if augment.rt60 > 0:
        length = max(2, int(augment.rt60 * RATE))
        decay = np.exp(-6.9 * np.arange(length) / length)
        response = rng.standard_normal(length) * decay
        response[0] = 0.0
        response /= np.sqrt(np.sum(response ** 2)) + 1e-12
        wet = convolve(audio, response)
        audio = (1 - augment.wet) * audio + augment.wet * wet * rms(audio) / (rms(wet) + 1e-12)
    if augment.lowpass > 0 and len(audio) > 1:
        audio = band_limit(audio, augment.highpass, augment.lowpass)
    if augment.snr_db is not None:
        noise = coloured_noise(len(audio), augment.colour, rng)
        audio = audio + noise * rms(audio) / (10 ** (augment.snr_db / 20))
    peak = float(np.max(np.abs(audio))) if len(audio) else 0.0
    if peak > 0.99:
        audio = audio * 0.99 / peak
    audio = audio * 10 ** (augment.gain_db / 20)
    augmented: np.ndarray = np.clip(audio, -1.0, 1.0).astype(np.float32)
    return augmented


def hz_to_mel(hz: np.ndarray) -> np.ndarray:
    mel: np.ndarray = np.asarray(2595.0 * np.log10(1.0 + hz / 700.0), dtype=np.float64)
    return mel


def mel_to_hz(mel: np.ndarray) -> np.ndarray:
    hz: np.ndarray = np.asarray(700.0 * (10 ** (mel / 2595.0) - 1.0), dtype=np.float64)
    return hz


@lru_cache(maxsize=1)
def mel_filters() -> torch.Tensor:
    bins = FFT // 2 + 1
    freqs = np.linspace(0, RATE / 2, bins)
    edges = mel_to_hz(np.linspace(hz_to_mel(np.array(20.0)), hz_to_mel(np.array(RATE / 2)), MELS + 2))
    bank = np.zeros((bins, MELS))
    for m in range(MELS):
        low, centre, high = edges[m], edges[m + 1], edges[m + 2]
        rising = (freqs - low) / (centre - low)
        falling = (high - freqs) / (high - centre)
        bank[:, m] = np.maximum(0.0, np.minimum(rising, falling))
    return torch.from_numpy(bank.astype(np.float32))


@lru_cache(maxsize=1)
def hann() -> torch.Tensor:
    return torch.hann_window(WINDOW, periodic=True, dtype=torch.float32)


def frames_to_mel(frames: torch.Tensor) -> torch.Tensor:
    power = torch.fft.rfft(frames * hann(), n=FFT).abs().square()
    mel = power @ mel_filters()
    return (torch.log10(mel.clamp_min(1e-10)) + 4.0) / 4.0


def log_mel(samples: torch.Tensor) -> torch.Tensor:
    if len(samples) < WINDOW:
        return torch.zeros(0, MELS)
    return frames_to_mel(samples.float().unfold(0, WINDOW, HOP))


def frame_count(samples: int) -> int:
    return 0 if samples < WINDOW else 1 + (samples - WINDOW) // HOP


class StreamingFeatures:
    def __init__(self) -> None:
        self.buffer = torch.zeros(0)

    def push(self, samples: torch.Tensor) -> torch.Tensor:
        self.buffer = torch.cat([self.buffer, samples.float()])
        count = frame_count(len(self.buffer))
        if count == 0:
            return torch.zeros(0, MELS)
        features = frames_to_mel(self.buffer[:(count - 1) * HOP + WINDOW].unfold(0, WINDOW, HOP))
        self.buffer = self.buffer[count * HOP:]
        return features


class EnergyDetector:
    def __init__(self, margin_db: float = 10.0, minimum_db: float = -50.0, adapt: float = 0.002) -> None:
        self.margin = margin_db
        self.minimum = minimum_db
        self.adapt = adapt
        self.floor: float | None = None

    def level(self, frame: bytes) -> float:
        samples = np.frombuffer(frame, dtype="<i2").astype(np.float64) / 32768.0
        power = float(np.mean(samples ** 2)) if len(samples) else 0.0
        return max(-100.0, 10 * math.log10(power + 1e-10))

    def is_speech(self, frame: bytes, sample_rate: int) -> bool:
        if sample_rate != RATE:
            raise ValueError("Expected 16 kHz audio")
        level = self.level(frame)
        if self.floor is None or level < self.floor:
            self.floor = level
        else:
            self.floor += self.adapt * (level - self.floor)
        return level > max(self.floor + self.margin, self.minimum)
