# MiniMac edge experiment 07

This local CPU kit runs a two-axis simulator. It has no hardware control
interface. The tests used an Apple silicon Mac with Python 3.12 and PyTorch
2.9. A Raspberry Pi 4 Model B with 8 GB is a possible target. Installation,
latency and memory on that board are unverified.

## Run locally

Extract the archive into a new directory. From `minimac-edge`, use a
64-bit Python environment with the packages in `requirements.txt`. For
offline installation, supply a local wheel directory for your OS and CPU.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install --no-index --find-links /path/to/local/wheels -r requirements.txt
python -m scripts.edge_demo --report board.json
python -m scripts.verify_edge performance.json --replay-run online-language-07
```

The kit includes the model weights, tokenizer, motion model, grounding
adapter, saved online weights and optimizer, state reader and student policy.
Only load a trusted local copy. Hash checks detect inconsistent files. They
do not authenticate the author of a replaced archive. Training corpora and
personal preferences are excluded.

`edge-run.txt` selects the packaged model. In a source checkout add
`--run online-language-07 --tokenizer /path/to/wikitext_8k_byte_level`
to the edge demo and route commands. Use fresh output paths on each run.

## Confirm a simulated route

```sh
python -m scripts.voice_activity --wav synthetic-speech.wav
python -m scripts.reason_edge --voice synthetic-speech.wav --record preview.json
python -m scripts.reason_edge --voice synthetic-speech.wav \
  --instruction "move right then move up then move right" \
  --inventory "add red then add blue then clear both then add blue then remove red" \
  --record demo.json
python -m scripts.verify_edge demo.json
python -m scripts.reason_edge --student --instruction "go left then go home" --record student.json
```

The speech detector processes 20 ms frames of 16 kHz mono signed 16-bit
PCM. An offline PocketSphinx grammar provides a tentative transcription.
The bundled WAV is synthetic. Speech alone produces a preview. Motion
requires a matching typed route. A transcript cannot authenticate a speaker.
Only the instruction argument can select a typed route. Text completions,
the inventory result and the learned route estimate are informational.

Use one to six clauses beginning with `go` or `move`, followed by `left`,
`right`, `down`, `up` or `home`. Join them with `then`. A stop or cancel
command suppresses the route. Invalid or conflicting inputs have no motion
events. The route simulator enforces waypoint limits, a maximum of 48 ticks,
finite observations, consistent position and velocity, and one accepted
observation per decision revision. These are software checks in a bounded
experiment. There is no live microphone or continuous emergency stop in this
program. Records contain the supplied prompt, transcript and observations,
so use non-sensitive test data.

The default planner looks six steps ahead, scores alternative paths and
executes the first command. The optional student chooses from the same nine
commands. Each feedback step changes the lag estimate, part of the motion
network, the grounding adapter and the final attention output projection
and normalization in the language model. The prior observation is replayed
during learning. Duplicate submissions are rejected. Route updates stay in
memory unless `--save new-state.pt` is given.

## Compare language generation and learning

```sh
python -m scripts.edge_demo --prompt "When the battery of a robot runs low,"
python -m scripts.edge_demo --greedy --prompt "When the battery of a robot runs low,"
python -m scripts.edge_demo --recall --prompt "The robot was named Miro. The robot was named"
python -m scripts.edge_demo --learn 4
python -m scripts.edge_demo --vote
```

The default decoder ranks four alternatives and adds a cost for repeating
four-token spans. Greedy decoding always takes the top token. Optional
prefix recall uses observations from the current prompt only. The smoke
test loads revision 320, forecasts one movement and reports throughput and
peak resident memory. `--learn` runs a separate synthetic adaptation exercise.
It resumes and saves `checkpoints/online-language-07/local-learning.pt`.
The original checkpoint is preserved. `--vote` stores one local choice per
trial in `checkpoints/preferences.sqlite` and uses it to rank paths in the
voting exercise.

## Measured results

The two new training streams provided 14,680,064 additional predictions.
They mixed WikiText, FineWeb-Edu, local books and, in the first stream,
OpenAssistant dialogue. The selected models minimized validation loss.
Full-vocabulary next-token accuracy uses the true preceding tokens. The
denominator is the number of token positions. Earlier pretraining overlap
is unknown. Generated answers can be repetitive or factually incorrect.

| Language test | Targets | 05 | 06 | 07 |
|---|---:|---:|---:|---:|
| Fixed passages | 16,384 | 31.56% | 34.46% | 35.71% |
| 16 additional passages | 65,536 | 33.87% | 36.68% | 37.62% |
| Three reserved books | 24,576 | 25.47% | 29.58% | 30.60% |
| Gutenberg volume 11 | 8,192 | 26.06% | 31.45% | 32.67% |

Fixed-passage perplexity fell from 47.56 to 34.65. The original 07 archive
includes an invalid Stack Overflow capture. It contains binary data and
260,859 replacement characters. Disregard its individual scores and the
combined `independent` group, including its recall figures. This table now
reports the separate Gutenberg row. The optional programming adapter
in `CODE.md` uses different data. On 20 generation prompts, greedy
repetition rose from 38.4% in 05 to 45.4% in 07. The 07 search decoder
repeated 18 of 866 four-token spans (2.1%). Generation lengths differ.
Lower repetition alone says little about truthfulness.

| Simulated one-word motion questions | 05b | 06 | 07 |
|---|---:|---:|---:|
| Original three wordings | 94.74% | 92.86% | 96.46% |
| Four alternate wordings | 85.34% | 84.92% | 96.32% |
| Four additional wordings on a new seed | 76.43% | 76.26% | 94.96% |

Each wording set uses 1,024 simulated trajectories. Questions ask about the
horizontal axis, vertical axis or distance to a goal. Training first fits
the question type from pooled embeddings, then learns to produce a word
from that representation and predicted motion. After a change in simulated
control lag, mean 12-step position error fell from 0.1810 to 0.0079. The
Mac measured a median 18.2 ms and p95 87.4 ms from feedback to the next
decision in the 320-update experiment. These timings exclude audio, hardware
and communications and provide no hard real-time guarantee.

The state reader answered 240 of 240 synthetic seven-clause questions.
Reading only the last clause yielded 172 correct. The local planner supplied
12,288 simulated action examples to the 5,577-parameter student. It matched
188 of 192 held-out decisions. On separate 24-step rollouts the mean distance
to the goal was 0.0963 for one-step selection, 0.0892 for planning and
0.0925 for the student. These scores apply to this simulator and grammar.

## Verify results

`performance.json` contains observed decisions, model and data hashes,
per-row hit counts and losses, alternative scores, test results and
simulation outcomes. The verifier recalculates scores and replays the
simulator. With `--replay-run` it also reloads the weights and checks
motion question scores, reader predictions, policy actions and both
demonstrations. The pack omits the original evaluation text. Raw token
prediction can be rerun from the source checkout and local corpora as
described in `STREAM.md`. Timings are measurements from the original run.
