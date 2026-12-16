"""Tests for MiniMac's ears, the synthetic speech stream, evaluation and the talk loop."""
from __future__ import annotations

import ast
import json
import math
import random
import subprocess
import sys
import wave
from pathlib import Path

import numpy as np
import pytest
import torch

from src.speech.audio import (EnergyDetector, StreamingFeatures, apply_augment, draw_augment, log_mel,
                              pcm_bytes, decode, RATE)
from src.speech.corpus import (Recording, split_pool, split_speakers, split_voices, synthetic_spec)
from src.speech.ears import (Ears, EarsConfig, ctc_feasible, greedy, prefix_beam, tensor_sha256)
from src.speech.text import ProtectedGuard, normalise, spoken_ids, untokenize, usable
from src.speech.wer import corpus_errors, word_errors

ROOT = Path(__file__).resolve().parents[2]
TOKENIZER = Path.home() / "Custom_ML_Agent/data/tokenizers/wikitext_8k_byte_level"
CHECKPOINT = ROOT / "checkpoints/general-next-token-07/model.pt"
FFMPEG = Path("/opt/homebrew/bin/ffmpeg")
LETTERS = "abcdefghijklmnopqrstuvwxyz'"


def tone_speech(text: str, rate: int = 180, lead: int = 1600) -> np.ndarray:
    pieces = []
    step = 0.075 * 180 / rate
    for char in normalise(text):
        count = int(16000 * step)
        if char == " ":
            pieces.append(np.zeros(count // 2, dtype=np.float32))
            continue
        base = 300.0 + 90.0 * LETTERS.index(char)
        t = np.arange(count) / 16000
        pieces.append((0.3 * np.sin(2 * np.pi * base * t) + 0.2 * np.sin(2 * np.pi * 2.3 * base * t)).astype(np.float32))
    joined: np.ndarray = np.concatenate([np.zeros(lead, dtype=np.float32), *pieces, np.zeros(1600, dtype=np.float32)])
    return joined


@pytest.fixture(scope="module")
def tokenizer():
    from src.tokenization.bpe_tokenizer import BPETokenizer
    if not TOKENIZER.exists():
        pytest.skip("Local tokenizer is not available")
    return BPETokenizer.load(str(TOKENIZER))


@pytest.fixture(scope="module")
def embedding() -> torch.Tensor:
    from src.speech.ears import load_embedding
    if not CHECKPOINT.exists():
        pytest.skip("Language model checkpoint is not available")
    return load_embedding(CHECKPOINT)


def test_features_have_expected_shape_and_are_deterministic():
    rng = np.random.default_rng(3)
    samples = torch.from_numpy(rng.standard_normal(16000).astype(np.float32) * 0.1)
    first = log_mel(samples)
    second = log_mel(samples.clone())
    assert first.shape == (1 + (16000 - 400) // 160, 80)
    assert first.dtype == torch.float32
    assert torch.equal(first, second)
    assert torch.isfinite(first).all()


def test_streaming_features_match_whole_utterance():
    samples = torch.from_numpy(tone_speech("streaming works"))
    whole = log_mel(samples)
    stream = StreamingFeatures()
    parts = [stream.push(chunk) for chunk in samples.split(1234)]
    assert torch.allclose(torch.cat(parts), whole, atol=1e-5)


def test_output_layer_is_the_frozen_language_model_embedding(embedding):
    model = Ears(EarsConfig(width=32, layers=1), embedding)
    original = embedding.clone()
    assert model.embedding.shape == (8000, 896)
    assert torch.equal(model.embedding, original)
    assert all(parameter is not model.embedding for parameter in model.parameters())
    assert not model.embedding.requires_grad
    assert "embedding" not in model.state_dict()
    optimizer = torch.optim.AdamW(model.parameters(), lr=1e-2)
    features = torch.randn(2, 40, 80)
    for _ in range(3):
        log_probs, _ = model(features)
        loss = -log_probs[..., :8000].mean()
        optimizer.zero_grad()
        loss.backward()
        optimizer.step()
    assert torch.equal(model.embedding, original)
    assert tensor_sha256(model.embedding) == tensor_sha256(original)
    hidden = torch.randn(3, 896)
    scores = model.score(hidden)
    assert torch.allclose(scores[:, :8000], hidden @ original.T, atol=1e-4)
    assert scores.shape == (3, 8001)


def test_ctc_targets_are_the_tokenizer_ids_of_the_spoken_sentence(tokenizer):
    sentence = "Hello, World! It's a NEW day."
    assert spoken_ids(tokenizer, sentence) == tokenizer.encode(" hello world it's a new day")
    assert spoken_ids(tokenizer, "MISTER QUILTER IS THE APOSTLE") == tokenizer.encode(" mister quilter is the apostle")


def test_normalise_is_one_spoken_form_for_both_sources():
    assert normalise("Hello, World!") == "hello world"
    assert normalise("MISTER QUILTER'S MANNER") == "mister quilter's manner"
    assert normalise("  a well-known 'quote' -- here.  ") == "a well known quote here"
    assert normalise("Café naïve") == "cafe naive"
    assert normalise("") == ""


def test_untokenize_restores_wikitext_spacing():
    assert untokenize("the Pain @-@ Capable act , and Maloney 's bill .") == "the Pain-Capable act, and Maloney's bill."
    assert untokenize("`` i 'm saying that you 're not , '' he says .") == "\"i'm saying that you're not,\" he says."


def test_usable_rejects_markup_digits_acronyms_and_other_languages():
    assert usable("The quiet river runs past the old mill every morning.")
    assert not usable("In 2013 the House passed the bill with near unanimous support.")
    assert not usable("The NASA mission was launched from the coast of the state.")
    assert not usable("De quelle couleur est le cheval blanc de la reine ce matin?")
    assert not usable("See [[link]] for the list of things that we have here.")
    assert not usable("Too short.")
    assert not usable("Mr. Smith went to the market with his old friend today.")


def test_protected_guard_blocks_shared_spans():
    guard = ProtectedGuard(["The quick brown fox jumps over the lazy dog near the river bank today."])
    assert guard.blocks("Yesterday the quick brown fox jumps over the lazy dog near the house.")
    assert guard.blocks("The lazy dog near the river.")
    assert not guard.blocks("A completely different sentence about the weather and the sea.")


def test_voice_split_holds_out_whole_voice_families():
    voices = ["Samantha", "Reed (English (UK))", "Reed (English (US))", "Moira", "Sandy (English (UK))",
              "Sandy (English (US))", "Bells", "Daniel", "Kathy", "Rishi"]
    train, held, excluded = split_voices(voices)
    assert set(train).isdisjoint(held)
    assert "Bells" in excluded and "Bells" not in train and "Bells" not in held
    assert {"Sandy (English (UK))", "Sandy (English (US))", "Moira", "Kathy", "Rishi"} == set(held)
    assert {"Samantha", "Reed (English (UK))", "Reed (English (US))", "Daniel"} == set(train)


def test_held_out_sentences_never_enter_the_training_stream():
    words = ["river", "stone", "light", "garden", "window", "music", "morning", "paper", "orange", "silver"]
    rng = random.Random(5)
    pool = [" ".join(rng.choice(words) for _ in range(6)).capitalize() + "." for _ in range(400)]
    pool += [pool[0].upper(), pool[1].lower()]
    split = split_pool(pool, seed=11, test=30, dev=10, check=8)
    held = {normalise(s) for s in split.test + split.dev + split.check}
    assert len(held) == len(split.test) + len(split.dev) + len(split.check)
    assert held.isdisjoint(normalise(s) for s in split.train)
    train_voices = ["Samantha", "Daniel", "Karen"]
    seen_voices = set()
    for index in range(2000):
        spec = synthetic_spec(index, 11, split.train, train_voices)
        assert normalise(spec.text) not in held
        seen_voices.add(spec.voice)
        assert 130 <= spec.rate <= 260
    assert seen_voices == set(train_voices)
    assert synthetic_spec(17, 11, split.train, train_voices) == synthetic_spec(17, 11, split.train, train_voices)
    session = {(synthetic_spec(i, 11, split.train, train_voices).voice, synthetic_spec(i, 11, split.train, train_voices).rate)
               for i in range(16, 24)}
    assert len(session) == 1


def test_batched_synthesis_splits_on_inserted_pauses():
    from src.speech.audio import split_on_pauses
    pause = np.zeros(int(1.3 * 16000), dtype=np.float32)
    parts = [tone_speech(t, lead=0) for t in ("first one here", "second, with a comma", "third")]
    joined = np.concatenate([parts[0], pause, parts[1], pause, parts[2]])
    pieces = split_on_pauses(joined, 3)
    assert len(pieces) == 3
    for piece, part in zip(pieces, parts):
        assert abs(len(piece) - len(part)) < 0.25 * 16000
    with pytest.raises(ValueError):
        split_on_pauses(parts[0], 3)


def test_real_speakers_are_held_out_whole():
    recordings = [Recording(f"{s}-1-{i}", str(s), Path(f"/x/{s}-1-{i}.flac"), "a b c") for s in range(20) for i in range(5)]
    train, validation = split_speakers(recordings, held=3, seed=2)
    assert {r.speaker for r in train}.isdisjoint({r.speaker for r in validation})
    assert len({r.speaker for r in validation}) == 3
    assert len(train) + len(validation) == len(recordings)


def test_greedy_collapses_repeats_and_removes_blanks():
    blank = 5
    path = [1, 1, blank, 1, 2, 2, blank, blank, 3, blank]
    log_probs = torch.full((len(path), 6), -10.0)
    for t, token in enumerate(path):
        log_probs[t, token] = 0.0
    assert greedy(log_probs, blank) == [1, 1, 2, 3]
    assert greedy(torch.full((4, 6), -10.0).index_fill_(1, torch.tensor([blank]), 0.0), blank) == []


def test_prefix_beam_agrees_with_greedy_on_a_peaked_path():
    blank = 4
    path = [blank, 2, 2, blank, 2, 3, blank]
    log_probs = torch.full((len(path), 5), -8.0)
    for t, token in enumerate(path):
        log_probs[t, token] = -0.01
    log_probs = log_probs.log_softmax(-1)
    best = prefix_beam(log_probs, blank, beam=4)
    assert best[0][0] == [2, 2, 3]
    assert best[0][1] <= 0
    assert all(best[i][1] >= best[i + 1][1] for i in range(len(best) - 1))


def test_ctc_feasibility_counts_repeats():
    assert ctc_feasible([1, 2, 3], 3)
    assert not ctc_feasible([1, 1, 2], 3)
    assert ctc_feasible([1, 1, 2], 4)


def test_word_error_rate_known_cases():
    assert word_errors("the cat sat", "the cat sat").rate == 0.0
    sub = word_errors("the cat sat", "the dog sat")
    assert (sub.substitutions, sub.deletions, sub.insertions, sub.words) == (1, 0, 0, 3)
    deletion = word_errors("the cat sat down", "the cat down")
    assert (deletion.substitutions, deletion.deletions, deletion.insertions) == (0, 1, 0)
    insertion = word_errors("the cat", "the big cat")
    assert (insertion.substitutions, insertion.deletions, insertion.insertions) == (0, 0, 1)
    assert insertion.rate == pytest.approx(0.5)
    empty = word_errors("one two three", "")
    assert (empty.deletions, empty.rate) == (3, 1.0)
    assert word_errors("Hello, World!", "hello world").rate == 0.0
    total = corpus_errors([("a b c d", "a x c d"), ("e f", "")])
    assert total.words == 6 and total.substitutions == 1 and total.deletions == 2
    assert total.rate == pytest.approx(0.5)


def test_streaming_ears_match_whole_utterance(embedding):
    torch.manual_seed(0)
    model = Ears(EarsConfig(width=48, layers=2), embedding).eval()
    features = torch.randn(1, 203, 80)
    with torch.no_grad():
        whole, _ = model(features)
        state = None
        parts = []
        for chunk in features.split(37, dim=1):
            out, state = model(chunk, state, final=False)
            parts.append(out)
        out, state = model(torch.zeros(1, 0, 80), state, final=True)
        parts.append(out)
    streamed = torch.cat(parts, dim=1)
    assert streamed.shape == whole.shape
    assert torch.allclose(streamed, whole, atol=1e-5)


def test_tiny_model_overfits_a_handful_of_utterances(tokenizer, embedding):
    torch.manual_seed(1)
    sentences = ["go home now", "the cat sat", "open the door"]
    feats = [log_mel(torch.from_numpy(tone_speech(s, lead=800))) for s in sentences]
    targets = [spoken_ids(tokenizer, s) for s in sentences]
    model = Ears(EarsConfig(width=96, layers=1), embedding)
    optimizer = torch.optim.AdamW(model.parameters(), lr=4e-3)
    batch = torch.nn.utils.rnn.pad_sequence(feats, batch_first=True)
    lengths = torch.tensor([len(f) for f in feats])
    flat = torch.tensor([t for target in targets for t in target])
    target_lengths = torch.tensor([len(t) for t in targets])
    losses = []
    for _ in range(300):
        log_probs, _ = model(batch, lengths=lengths)
        out_lengths = model.output_lengths(lengths)
        loss = torch.nn.functional.ctc_loss(log_probs.transpose(0, 1), flat, out_lengths, target_lengths,
                                            blank=model.blank_id, reduction="sum") / target_lengths.sum()
        optimizer.zero_grad()
        loss.backward()
        optimizer.step()
        losses.append(loss.item())
        if loss.item() < 0.02:
            break
    assert losses[-1] < losses[0] * 0.1
    model.eval()
    with torch.no_grad():
        log_probs, _ = model(batch, lengths=lengths)
    out_lengths = model.output_lengths(lengths)
    for i, target in enumerate(targets):
        assert greedy(log_probs[i, :out_lengths[i]], model.blank_id) == target
        assert tokenizer.decode(greedy(log_probs[i, :out_lengths[i]], model.blank_id)).strip() == sentences[i]


def test_augmentation_is_deterministic_and_bounded():
    samples = tone_speech("augment me please")
    first_aug = draw_augment(random.Random(4), 1.0)
    again = draw_augment(random.Random(4), 1.0)
    assert first_aug == again
    one = apply_augment(samples, first_aug, 9)
    two = apply_augment(samples, again, 9)
    assert np.array_equal(one, two)
    assert np.abs(one).max() <= 1.0
    assert one.dtype == np.float32
    assert 0.8 * len(samples) / first_aug.speed < len(one) < 1.2 * len(samples) / first_aug.speed + 16000


def test_energy_detector_finds_speech_with_existing_boundaries():
    from scripts.voice_activity import BYTES, boundaries
    quiet = np.zeros(16000, dtype=np.float32)
    signal = np.concatenate([quiet, tone_speech("hello there my friend"), quiet])
    pcm = pcm_bytes(signal)
    frames = [pcm[i:i + BYTES] for i in range(0, len(pcm) - BYTES + 1, BYTES)]
    events = list(boundaries(frames, EnergyDetector()))
    assert events[0][0] == "speech_start" and events[-1][0] == "speech_end"
    assert 900 <= events[0][1] <= 1300
    assert events[-1][1] >= 2000


@pytest.mark.skipif(not FFMPEG.exists(), reason="ffmpeg is not available")
def test_decode_converts_any_rate_to_16k_mono(tmp_path):
    path = tmp_path / "clip.wav"
    samples = tone_speech("convert me")
    resampled = np.interp(np.arange(0, len(samples), 16000 / 22050), np.arange(len(samples)), samples)
    with wave.open(str(path), "wb") as out:
        out.setnchannels(2)
        out.setsampwidth(2)
        out.setframerate(22050)
        pcm = (np.clip(resampled, -1, 1) * 32767).astype("<i2")
        out.writeframes(np.repeat(pcm, 2).tobytes())
    audio = decode(path)
    assert audio.dtype == np.float32
    assert abs(len(audio) - len(samples)) < 400


@pytest.mark.skipif(not FFMPEG.exists(), reason="ffmpeg is not available")
def test_human_folder_evaluation_path(tmp_path, tokenizer, embedding):
    from scripts.speech_eval import evaluate_folder
    folder = tmp_path / "people"
    folder.mkdir()
    for name, text in (("one", "Good morning."), ("two", "Open the door, please!")):
        with wave.open(str(folder / f"{name}.wav"), "wb") as out:
            out.setnchannels(1)
            out.setsampwidth(2)
            out.setframerate(16000)
            out.writeframes(pcm_bytes(tone_speech(text)))
        (folder / f"{name}.txt").write_text(text + "\n")
    (folder / "orphan.wav").write_bytes((folder / "one.wav").read_bytes())
    model = Ears(EarsConfig(width=32, layers=1), embedding).eval()
    report = evaluate_folder(folder, model, tokenizer)
    assert report["utterances"] == 2
    assert report["missing_transcripts"] == ["orphan.wav"]
    assert report["words"] == 2 + 4
    wer = report["wer"]
    examples = report["examples"]
    assert isinstance(wer, float) and 0.0 <= wer <= 10.0
    assert isinstance(examples, list)
    assert {item["name"] for item in examples} == {"one", "two"}
    assert examples[0]["reference"] in {"good morning", "open the door please"}


MOTION_MODULES = frozenset({"src.continual.guarded", "src.continual.robot_world", "src.continual.online_world",
                            "src.continual.robot_scenarios", "src.continual.robot_vision",
                            "src.continual.sensor_stream", "src.data.motion", "src.model.policy",
                            "scripts.reason_edge", "scripts.robot_lab", "scripts.edge_demo", "scripts.adapt_world",
                            "scripts.live_sensors", "scripts.robot_data", "scripts.sensor_audit",
                            "scripts.verify_world", "start_lab"})
SPEECH_FILES = ("scripts/talk.py", "scripts/speech_eval.py", "scripts/speech_stream.py", "scripts/speech_corpus.py",
                "scripts/voice_activity.py")


def speech_sources() -> list[Path]:
    return [ROOT / name for name in SPEECH_FILES] + sorted((ROOT / "src/speech").glob("*.py"))


def test_motion_modules_named_by_the_safeguards_exist():
    for module in MOTION_MODULES:
        assert (ROOT / (module.replace(".", "/") + ".py")).is_file(), module
    reason = ast.parse((ROOT / "scripts/reason_edge.py").read_text())
    assert "authorize_request" in {node.name for node in ast.walk(reason) if isinstance(node, ast.FunctionDef)}
    guarded = ast.parse((ROOT / "src/continual/guarded.py").read_text())
    assert "SimulationGuard" in {node.name for node in ast.walk(guarded) if isinstance(node, ast.ClassDef)}


def test_talk_loop_never_imports_or_calls_robot_movement_code():
    code = ("import sys, json\nimport scripts.talk, scripts.speech_eval, scripts.speech_stream, scripts.speech_corpus\n"
            "print(json.dumps(sorted(m for m in sys.modules if m.startswith(('src', 'scripts', 'start_lab')))))")
    result = subprocess.run([sys.executable, "-c", code], cwd=ROOT, capture_output=True, text=True, check=True)
    loaded = set(json.loads(result.stdout.strip().splitlines()[-1]))
    assert loaded.isdisjoint(MOTION_MODULES)
    forbidden_modules = tuple(MOTION_MODULES)
    forbidden_names = {"simulate", "simulate_route", "authorize_request", "commands", "waypoints",
                       "SimulationGuard", "move", "act", "authorize"}
    for path in speech_sources():
        tree = ast.parse(path.read_text())
        for node in ast.walk(tree):
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                names = [alias.name for alias in node.names]
                module = node.module if isinstance(node, ast.ImportFrom) else ""
                assert not any((module or name).startswith(forbidden_modules) for name in names), path
                assert not set(names) & forbidden_names, path
            if isinstance(node, ast.Call):
                func = node.func
                name = func.id if isinstance(func, ast.Name) else func.attr if isinstance(func, ast.Attribute) else ""
                assert name not in forbidden_names, (path, name)


def test_talk_report_labels_each_stage_by_origin():
    from scripts.talk import ORIGINS, TRAINED_ON, labelled
    report = labelled(transcript="hello there", reply="i am here", speech=[{"event": "speech_start", "at_ms": 60}],
                      spoken=None, trained_on=TRAINED_ON["synthetic"])
    ears, answer, voice, motion = (report[key] for key in ("ears", "reply", "voice", "robot_motion"))
    assert isinstance(ears, dict) and isinstance(answer, dict) and isinstance(voice, dict)
    assert isinstance(motion, dict)
    assert ears["origin"] == ORIGINS["ears"]
    assert "MiniMac's own" in ears["origin"]
    assert ears["trained_on"].startswith("synthetic speech only")
    assert "LibriSpeech" in TRAINED_ON["mixed"] and "synthetic" in TRAINED_ON["mixed"]
    assert answer["origin"] == ORIGINS["reply"]
    assert voice["origin"] == ORIGINS["voice"]
    assert "not MiniMac" in voice["origin"]
    assert motion["started"] is False


def test_resuming_continues_the_stream_position(tmp_path, embedding):
    from scripts.speech_stream import StreamConfig, Trainer
    sentences = [f"the {w} is near the {v}" for w in ("cat", "dog", "bird", "fish") for v in ("door", "tree", "lake")]
    config = StreamConfig(arm="synthetic", seed=3, batch_seconds=6.0, width=24, layers=1, workers=1,
                          augment=0.0, check_every=0, save_every=0, group=3)

    def synth(texts: list[str], voice: str, rate: int) -> list[np.ndarray]:
        return [tone_speech(text, rate) for text in texts]

    def make() -> Trainer:
        return Trainer(config, embedding, sentences, ["Samantha", "Daniel"], [], tmp_path / "run",
                       synthesizer=synth, check=[], progress=None)

    first = make()
    first.run(max_batches=3)
    first.save()
    consumed_first = list(first.consumed)
    position = first.position()
    resumed = make()
    assert resumed.position() == position
    assert resumed.step == 3
    resumed.run(max_batches=2)
    straight = Trainer(config, embedding, sentences, ["Samantha", "Daniel"], [], tmp_path / "other",
                       synthesizer=synth, check=[], progress=None)
    straight.run(max_batches=5)
    assert consumed_first + resumed.consumed == straight.consumed
    assert resumed.step == 5
    assert math.isfinite(resumed.last_loss)


SENTENCES = [f"the {w} is near the {v}" for w in ("cat", "dog", "bird", "fish") for v in ("door", "tree", "lake")]
VOICES = ["Samantha", "Daniel"]
CAPTURE_MODULES = frozenset({"sounddevice", "pyaudio", "speech_recognition", "soundcard", "alsaaudio", "AVFoundation",
                             "objc", "Foundation", "CoreAudio", "pvrecorder", "pyaudiowpatch", "audiorecorder"})
CAPTURE_WORDS = ("avfoundation", "coreaudio", "audiotoolbox", "audioqueue", "avcapture", "avaudioengine", "arecord",
                 "sox", "dshow", "pulseaudio", "alsa_input", "inputstream")
PROCESS_CALLS = frozenset({("subprocess", "run"), ("subprocess", "Popen"), ("subprocess", "call"),
                           ("subprocess", "check_call"), ("subprocess", "check_output"), ("os", "system"),
                           ("os", "popen"), ("os", "execv"), ("os", "execvp"), ("os", "spawnv")})
PROCESS_SITES = {("audio.py", "decode"), ("audio.py", "synthesize"), ("talk.py", "render"), ("speech_corpus.py", "main")}


def tone_synth(texts: list[str], voice: str, rate: int) -> list[np.ndarray]:
    return [tone_speech(text, rate) for text in texts]


def process_sites(tree: ast.AST, owner: str = "<module>") -> set[str]:
    sites: set[str] = set()
    for child in ast.iter_child_nodes(tree):
        if isinstance(child, ast.Call) and isinstance(child.func, ast.Attribute) and \
                isinstance(child.func.value, ast.Name) and (child.func.value.id, child.func.attr) in PROCESS_CALLS:
            sites.add(owner)
        inner = child.name if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)) else owner
        sites |= process_sites(child, inner)
    return sites


def test_held_out_sentences_sharing_any_span_with_training_are_not_scored():
    from scripts.speech_eval import untouched
    train = ["He turns to me.", "The last man on Earth sat alone in a room.", "Then I heard it too, and we ran outside."]
    held = ["He turns to me with a grin.", "The shortest horror story: the last man on earth sat alone in a room.",
            "I heard it too.", "A quiet boat drifted past the harbour lights at dawn."]
    assert untouched(held, train) == ["A quiet boat drifted past the harbour lights at dawn."]


def test_rescoring_uses_the_weights_tuned_for_each_ears(tmp_path):
    from scripts.speech_eval import tuned_weights
    tuning = [{"model": {"ears": "arm-a/ears.pt"}, "best": {"alpha": 0.3, "beta": 1.0}},
              {"model": {"ears": "arm-b/ears.pt"}, "best": {"alpha": 0.0, "beta": 0.5}}]
    weights = tmp_path / "weights.json"
    weights.write_text(json.dumps({"tuning": tuning}))
    assert tuned_weights(weights, [Path("arm-b/ears.pt"), Path("arm-a/ears.pt")]) == [(0.0, 0.5), (0.3, 1.0)]
    with pytest.raises(ValueError):
        tuned_weights(weights, [Path("arm-c/ears.pt")])


def test_no_microphone_or_capture_device_is_opened_anywhere(tmp_path, monkeypatch):
    import scripts.talk as talk
    from src.speech import audio
    sites: set[tuple[str, str]] = set()
    for path in speech_sources():
        tree = ast.parse(path.read_text())
        for node in ast.walk(tree):
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                names = [alias.name for alias in node.names]
                if isinstance(node, ast.ImportFrom) and node.module:
                    names.append(node.module)
                    assert node.module not in ("subprocess", "os"), (path, node.module)
                assert not any(name.split(".")[0] in CAPTURE_MODULES for name in names), (path, names)
                assert not any(alias.name in ("subprocess", "os", "pty") and alias.asname for alias in node.names), path
                assert not any(name.split(".")[0] in ("pty", "multiprocessing") for name in names), (path, names)
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "getattr" and \
                    node.args and isinstance(node.args[0], ast.Name):
                assert node.args[0].id not in ("subprocess", "os", "asyncio"), path
            if isinstance(node, ast.Attribute):
                assert node.attr not in ("create_subprocess_exec", "create_subprocess_shell", "startfile"), path
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                assert not any(word in node.value.lower() for word in CAPTURE_WORDS), (path, node.value)
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and \
                    node.func.id in ("import_module", "__import__"):
                first = node.args[0]
                assert isinstance(first, ast.Constant) and isinstance(first.value, str), path
                assert first.value.split(".")[0] not in CAPTURE_MODULES, (path, first.value)
        sites |= {(path.name, owner) for owner in process_sites(tree)}
    assert sites == PROCESS_SITES
    commands: list[list[str]] = []

    def record(command: list[str], **kwargs: object) -> subprocess.CompletedProcess[bytes]:
        commands.append([str(part) for part in command])
        if command[0] == audio.SAY and str(command[command.index("-o") + 1]).endswith(".wav"):
            with wave.open(str(command[command.index("-o") + 1]), "wb") as out:
                out.setnchannels(1)
                out.setsampwidth(2)
                out.setframerate(16000)
                out.writeframes(pcm_bytes(tone_speech("hello there friend")))
        return subprocess.CompletedProcess(command, 0, stdout=pcm_bytes(tone_speech("from a file")), stderr=b"")

    monkeypatch.setattr(subprocess, "run", record)
    clip = tmp_path / "clip.flac"
    clip.write_bytes(b"")
    assert len(audio.decode(clip)) > 0
    assert len(audio.synthesize("hello there friend", "Samantha", 180)) > 0
    talk.render("hello there", tmp_path / "reply.aiff")
    ffmpeg, say, rendered = commands
    assert ffmpeg[0] == audio.FFMPEG and ffmpeg[ffmpeg.index("-i") + 1] == str(clip)
    assert "-f" not in ffmpeg[:ffmpeg.index("-i")]
    assert say[0] == audio.SAY and "-o" in say
    assert rendered[0] == audio.SAY and rendered[rendered.index("-o") + 1] == str(tmp_path / "reply.aiff")


def test_talk_reads_only_an_existing_file(tmp_path, monkeypatch):
    import scripts.talk as talk

    def refuse(path: Path) -> np.ndarray:
        raise AssertionError(f"decode must not run for {path}")

    monkeypatch.setattr(talk, "decode", refuse)
    monkeypatch.setattr(talk.torch, "set_num_threads", lambda count: None)
    for target in (str(tmp_path), "pipe:0", ":0", "default", "-", str(tmp_path / "missing.wav")):
        monkeypatch.setattr(sys, "argv", ["talk", "--wav", target])
        with pytest.raises(SystemExit):
            talk.main()

    decoded: list[Path] = []

    def record(path: Path) -> np.ndarray:
        decoded.append(path)
        too_long: np.ndarray = np.zeros(RATE * 61, dtype=np.float32)
        return too_long

    monkeypatch.setattr(talk, "decode", record)
    monkeypatch.chdir(tmp_path)
    for name in ("-", "pipe:0"):
        (tmp_path / name).write_bytes(b"RIFF")
        monkeypatch.setattr(sys, "argv", ["talk", "--wav", name])
        with pytest.raises(SystemExit):
            talk.main()
    assert decoded == [tmp_path.resolve() / "-", tmp_path.resolve() / "pipe:0"]
    assert all(path.is_absolute() for path in decoded)


def test_a_heard_motion_request_gets_a_reply_but_never_motion(tmp_path, monkeypatch, capsys, tokenizer, embedding):
    import scripts.talk as talk
    import src.speech.language as language
    heard = " move forward two steps and pick up the red cup"
    answer = " driving to the kitchen now"
    quiet = np.zeros(16000, dtype=np.float32)
    samples = np.concatenate([quiet, tone_speech(heard), quiet])
    request = tmp_path / "request.wav"
    with wave.open(str(request), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(16000)
        out.writeframes(pcm_bytes(samples))

    class Heard:
        def __init__(self, model: Ears) -> None:
            self.pushed = 0

        def push(self, piece: torch.Tensor) -> None:
            self.pushed += len(piece)

        def finish(self) -> None:
            assert self.pushed > 0

        def tokens(self) -> list[int]:
            return list(tokenizer.encode(heard))

    commands: list[list[str]] = []

    def record(command: list[str], **kwargs: object) -> subprocess.CompletedProcess[bytes]:
        commands.append([str(part) for part in command])
        return subprocess.CompletedProcess(command, 0, stdout=b"", stderr=b"")

    def ears(path: Path, matrix: torch.Tensor) -> tuple[Ears, dict[str, object]]:
        return Ears(EarsConfig(width=16, layers=1), matrix).eval(), {"stream": {"config": {"arm": "mixed"}}}

    def respond(model: object, prompt: list[int], end: int, newline: list[int], limit: int) -> list[int]:
        assert tokenizer.decode(prompt).strip() == normalise(heard)
        return list(tokenizer.encode(answer))

    monkeypatch.setattr(talk, "decode", lambda path: samples)
    monkeypatch.setattr(talk, "Listener", Heard)
    monkeypatch.setattr(talk, "load_tokenizer", lambda: tokenizer)
    monkeypatch.setattr(talk, "load_embedding", lambda path: embedding)
    monkeypatch.setattr(talk, "load_ears", ears)
    monkeypatch.setattr(language, "load_language", lambda path, size: None)
    monkeypatch.setattr(language, "reply", respond)
    monkeypatch.setattr(torch, "set_num_threads", lambda count: None)
    monkeypatch.setattr(subprocess, "run", record)
    spoken = tmp_path / "reply.aiff"
    monkeypatch.setattr(sys, "argv", ["talk", "--wav", str(request), "--speak", str(spoken)])
    before = set(sys.modules)
    talk.main()
    out = capsys.readouterr().out
    report = json.loads(out[out.index("{"):])
    assert report["ears"]["transcript"] == normalise(heard)
    assert report["reply"]["text"] == answer.strip()
    assert report["robot_motion"]["started"] is False
    assert commands == [[talk.SAY, "-v", talk.VOICE, "-o", str(spoken), answer.strip()]]
    assert not {m for m in set(sys.modules) - before if m.startswith(tuple(MOTION_MODULES))}


def test_training_labels_are_the_known_text_and_never_a_model_guess(tmp_path, monkeypatch, tokenizer, embedding):
    import scripts.speech_stream as stream
    texts = ["open the window please", "the river runs past the mill", "go home now", "the lamp is on the table",
             "we walked along the shore", "a cold wind came down the hill"]
    real = [Recording(f"9-1-{i}", "9", tmp_path / f"9-1-{i}.flac", text) for i, text in enumerate(texts)]
    spoken = {r.path: r.text for r in real}
    trained: list[tuple[str, int, str, list[int]]] = []

    def guess(*args: object) -> list[int]:
        raise AssertionError("training must never decode the model's output")

    class Recorder(stream.Trainer):
        def train_step(self, batch: list[tuple[stream.Item, torch.Tensor, list[int]]]) -> float:
            trained.extend((item.source, item.index, item.text, target) for item, _, target in batch)
            return super().train_step(batch)

    monkeypatch.setattr(stream, "decode", lambda path: tone_speech(spoken[path]))
    monkeypatch.setattr(stream, "greedy", guess)
    config = stream.StreamConfig(arm="mixed", seed=5, batch_seconds=4.0, width=16, layers=1, workers=1, augment=0.0,
                                 real_augment=0.0, check_every=0, save_every=0, log_every=0, group=2,
                                 real_per_synthetic=1)
    trainer = Recorder(config, embedding, SENTENCES, VOICES, real, tmp_path / "run", synthesizer=tone_synth,
                       check=[], progress=None, tokenizer=tokenizer)
    trainer.run(max_batches=4)
    assert {source for source, _, _, _ in trained} == {"synthetic", "real"}
    for source, index, text, target in trained:
        known = synthetic_spec(index, 5, SENTENCES, VOICES, 2).text if source == "synthetic" else real[index].text
        assert text == known
        assert target == spoken_ids(tokenizer, known)


def test_scoring_the_check_set_never_changes_what_is_learned(tmp_path, tokenizer, embedding):
    from scripts.speech_stream import CheckItem, StreamConfig, Trainer
    check = [CheckItem("synthetic", text, tone_speech(text)) for text in ("open the door", "the cat sat")]

    def train(folder: Path, items: list[CheckItem], every: int) -> Trainer:
        torch.manual_seed(11)
        config = StreamConfig(arm="synthetic", seed=5, batch_seconds=4.0, width=16, layers=1, workers=1,
                              augment=0.0, check_every=every, save_every=0, log_every=0, group=2)
        trainer = Trainer(config, embedding, SENTENCES, VOICES, [], folder, synthesizer=tone_synth, check=items,
                          progress=None, tokenizer=tokenizer)
        trainer.run(max_batches=4)
        return trainer

    threads = torch.get_num_threads()
    torch.set_num_threads(1)
    try:
        watched = train(tmp_path / "watched", check, 1)
        plain = train(tmp_path / "plain", [], 0)
    finally:
        torch.set_num_threads(threads)
    assert watched.timing["check"] > 0
    assert watched.consumed == plain.consumed
    watched_state = watched.model.state_dict()
    plain_state = plain.model.state_dict()
    assert watched_state.keys() == plain_state.keys()
    for name, value in watched_state.items():
        assert torch.equal(value, plain_state[name]), name
