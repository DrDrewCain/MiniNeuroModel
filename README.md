# MiniNeuroModel

MiniMac is a mixture-of-experts language model with 1,009,661,184 parameters: 101 routed experts in 16 layers, one expert per layer for each token, so about 190.8 million parameters are active for each token. This repository also holds a browser simulator of an autonomous delivery fleet that the model runs in and learns from. The project began as MiniMacLLM, a small language model with continual learning on Apple Silicon, and the repository still contains that code.

MiniMac is a language model so far. It has had only 24 training steps since it was grown from its dense 190.7M-parameter parent, and its weights have not been trained on the simulator yet: what it learns there is kept in a small regression on its hidden state (see Status).

The simulator is a simulation only, and unarmed: the machines deliver, survey and find things.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

## Status

Works today:

- The simulator runs in a browser from a local Python server, with real cities, drones, rovers, people, traffic, day and night, and weather, once Three.js and the built 3D models are in place (see below).
- MiniMac-13, the 1,009,661,184 parameter mixture-of-experts model (about 190.8M active per token), grown from a dense 190,698,368 parameter language model trained with MLX on Apple Silicon, and trained for only 24 steps since.
- MiniMac-13 runs on the simulator page. The page loads it into a web worker, unless it is turned off (`?model=off`, an automated browser, or a check, snapshot or patrol run): all 1,009,661,184 parameters, as 8-bit weights with one 32-bit scale per row and the norms and routers in 32-bit floats (about 1.01 GB), each file checked against the SHA-256 in the package's manifest before it is used.
- Every order a drone, rover or walking courier gets goes to one forward pass of the model, on a short text of the facts known at the offer: straight-line distances, parcel weight, charge, wind, temperature, rain, time until due, and the route metres, climb and crossings the planner found. Two small regressions with no learning rate, one on the model's final hidden state and one on the same facts as plain numbers, are joined into MiniMac's expected time and charge, each counting by how right it has lately been. Each finished delivery that may teach is scored first and then learned from, and the lessons stay in the browser.
- For each trip the page states one expected time and charge and says whose it is. A fixed test, run per place and kind of machine on every delivery, compares MiniMac's number with the planner's quote less its usual miss. Where MiniMac is ahead by enough, its number is stated; otherwise the planner's. Only deliveries MiniMac had read before they ended count. On one recorded hour per city with the page's own code, the stated time was 23.7 s off against the planner's 25.1 s for drones in Chicago and 33.5 s against 34.8 s in Tokyo, both numbers fixed when the trip started. On the recorded hours the trained model beat a random map of the same facts and its own untrained copy in Chicago; in Tokyo no difference is shown. The Tokyo gain rests on two trips that the planner quoted far too long: struck from the comparison, it is shut again at the end. Chicago is thin too: without its three largest gains it still opens in the page's order of events, but not in the order the measurement used. Charge in Chicago gained next to nothing (1.52% against 1.53%), and rovers stayed with the planner. If the model fails to load, every trip is the planner's: the card says that MiniMac could not load and gives the planner's number. With `?model=off`, or in an automated browser, no learner runs at all and the card gives the planner's bare quote. The route planner still gives out every order, because a better number has not yet made a better choice of machine. [docs/live-learning.md](docs/live-learning.md) describes it.
- Real-time learning measured on the dense parent: 320 online updates on a simulated mover, described below.
- Two small separate models: one that predicts a rover's motion and one that copies a beam planner.
- Drones fly on measured physics. Their flight power is calibrated on 200 real flights of a delivery drone, they meet the wind by height with its gusts, and their battery holds less in the cold. Each route gets two prices: a cautious one decides whether a drone may go and still get back to a charger with its reserve, and the energy the trip will probably use ranks the bids. A drone is not sent where the mean wind at its height is above the 12 m/s its maker rates it for; that order waits, with the reason, until the wind falls. 0% in the air is rare now but not gone: in 200 full runs of Chicago and Tokyo on a simulated slow machine, 2 had a drone at 0% in the air, for 37 s and 43 s, and it flew on, which no real drone could; on the 106 runs also made with the flight code before this release it was 1 run against 7. A drone with no way to its charger can still end at 0% for good; a landing for that case is being built. [docs/energy-model.md](docs/energy-model.md) describes the model, its sources and its known limits.

In progress, with no results yet:

- Training MiniMac as a JEPA-style world model on trips from the simulator.
- MiniMac choosing among the planner's feasible bids. Its rule is being revised and nothing of it is built.
- Road grip and icing in bad weather. Their design figures have tests, but nothing calls them yet.

## The simulator

What it shows:

- Real cities drawn from OpenStreetMap footprints and heights. The built index has 36 mapped cities. [CITIES.md](CITIES.md) describes how a city layer is built.
- Chicago with landmarks, trains, boats and bridges.
- Drones and rovers that take orders by themselves, charge at stations and are dispatched by real route.
- People and traffic.
- Day and night that follow the device clock.
- Current weather for a mapped city, fetched by the local server from Open-Meteo. The page itself contacts no outside host. Generated places, the tests and `?weather=sim` use seeded weather.
- Three panels (Flight, Flight Record, Diagnostics) and an Observatory.
- An original lo-fi score.

Start it:

```sh
python -m scripts.world_lab --port <port>
```

Then open `http://127.0.0.1:<port>/`. The server listens on the loopback address only. Add `--no-live-weather` to stop it asking Open-Meteo at all. The server needs Python 3 and NumPy and does not import PyTorch. The page needs a browser with WebGL.

Add `--thoughts <directory>` to keep MiniMac's decision records in one file per day, `<directory>/YYYY-MM-DD.jsonl`. Without it the server keeps none. `python -m scripts.thought_store <directory>` prints each decision with its outcome and counts open, repeated and unreadable lines.

### What a fresh clone needs

A fresh clone cannot show the simulator until two things are in place: Three.js and the built 3D models. Without the models the server starts but the page stays at "Preparing flight...".

- Three.js is not in the repository. Put Three.js 0.169.0 at `data/robots-10/three.module.min.js`, or pass its location with `--three <file>`. The server checks the file against the SHA-256 recorded as `THREE_HASH` in `scripts/world_lab.py` and stops at startup without it.
- The built 3D models are not committed (`assets/models/` is git-ignored). Build them with Blender: `assets/blender/build_models.py` drives the builders in `assets/blender/families/`, and [assets/MODELS.md](assets/MODELS.md) has the command and the files it writes. Blender is not part of this repository.

Optional, or only needed for rebuilding:

- The 36 city layers are committed under `assets/cities/`. To make new ones, `scripts/index_city.py` turns OpenStreetMap tiles from `data/maps/` (not in the repository) into layers.
- The place gazetteer `assets/places.json` is git-ignored. `scripts/index_places.py` builds it from GeoNames files and an optional OpenStreetMap extract, and `scripts/index_scenery.py` builds the lake scenery. Both are described in assets/MODELS.md.
- No checkpoint is committed. The simulator does not need one. The camera readout `checkpoints/camera-11/camera.npz` is optional.

## The model

All numbers in this section come from the training records `metrics.json` in each checkpoint directory under `checkpoints/`. Those records are not in git, so a clone has none of them.

MiniMac's architecture: a decoder-only transformer with rotary position embeddings (base 10000, `rope_base`), grouped-query attention, RMSNorm and SwiGLU feed-forward layers, with the input and output embeddings tied (`tie_embeddings`). The code is in `src/model/llm.py`, `attention.py`, `embeddings.py`, `feedforward.py` and `normalization.py`. In grouped-query attention several query heads share one key and value head, which shrinks the key-value cache by the ratio of query heads to key-value heads. RMSNorm rescales by the root mean square only, with no mean subtraction. SwiGLU computes `(Swish(W1 x) * W3 x) W2`. The MiniMac variant replaces each SwiGLU layer with several experts and a router that sends each token to one expert (`src/model/sparse.py`).

The three configurations in `configs/` follow. The parameter counts come from building each model on PyTorch's meta device (no weights allocated), and the 16-bit size is the count times two bytes.

| Config | Vocabulary | d_model | Layers | Query / KV heads | d_ff | Max length | Parameters | 16-bit weights |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `small.yaml` | 32,000 | 512 | 6 | 8 / 2 | 2,048 | 2,048 | 39,197,184 | about 78 MB |
| `medium.yaml` | 8,000 | 896 | 16 | 14 / 2 | 3,584 | 1,024 | 190,698,368 | about 381 MB |
| `large.yaml` | 32,000 | 1,024 | 16 | 16 / 4 | 4,096 | 4,096 | 276,071,424 | about 552 MB |

`medium.yaml` builds exactly the dense parent that MiniMac-13 was grown from. No result is claimed here for the small and large configurations.

| Model | Parameters | Record | Result |
| --- | --- | --- | --- |
| MiniMac-13 | 1,009,661,184 (about 190.8M active per token) | `checkpoints/minimac-13/metrics.json` | 35.94% to 35.99% validation accuracy over 24 steps on 12,288 tokens of text |
| Dense parent, `general-next-token-07` | 190,698,368 | `checkpoints/general-next-token-01/metrics.json` (parameter count) | 35.71% next-token accuracy on 16,384 fixed-passage tokens, from [EDGE.md](EDGE.md) |
| Its continuation, `general-next-token-08` | 190,698,368 | `checkpoints/general-next-token-08/metrics.json` | 40.40% next-token validation accuracy after 24,576 steps and 50.3M tokens, MLX backend |
| world-02 | 11,410 weights | `checkpoints/world-02/metrics.json` | Predicts a rover's position and velocity (`src/model/world.py`) |
| planner-06 | 5,577 weights | `checkpoints/planner-06/metrics.json` | A copy of a beam planner |

MiniMac-13 is a dense language model grown into 101 routed experts with top-1 routing across 16 layers, written by `scripts/train_sparse.py` using `src/model/growth.py` and `src/model/sparse.py`. The record shows growth to 100 experts at step 0 and a 101st at step 12, after a validation plateau, with the parent's top token matched at 256 of 256 probe positions each time. Its parent is the run before `general-next-token-08` (both records carry the same parent hash), so the 40.40% figure belongs to the continued dense model and not to MiniMac-13. After growth MiniMac-13 was trained for only 24 steps, which moved validation accuracy from 35.94% to 35.99%.

The record marks `reload_match` and `eligible` as false. The reloaded model's logits differed by at most 2.5e-05 and it scored the same 35.99% on validation. The likely cause of `reload_match` being false is rounding: on Apple Accelerate a one-row matrix product rounds differently depending on where the weights sit in memory, which moves the logits by about 2.5e-05, and the 2.5e-05 in the record matches that. The record itself does not name a cause, and it predates the current reload bound in `src/model/growth.py` (1e-5 times the largest logit). For `eligible`, the record marks it false and nothing more is known here. Treat MiniMac-13 as an experiment, not a release.

`scripts/grow_minimac.py` is a second, separate route: it widens a dense model to twice the width with its outputs preserved. Its record, `checkpoints/minimac-12/growth.json`, shows a model of 1,001,629,440 parameters.

In progress: training MiniMac as a JEPA-style world model on trips from the simulator. It predicts in latent space with an action-conditioned predictor, keeps the mixture of experts and adds experts only when they lower held-out error. Running the model on the page is the other half of that work: it runs on every order and learns from deliveries (see Status), but its expectations decide nothing yet. Neither is finished and there are no results to report.

## Training and growth

The commands below were checked against each script's argument parser. They were not re-run for this document. The training text is not in the repository, so each command needs data you supply. Output directories must be new.

### Train a small model from your own text

Needs plain UTF-8 text files. Each step writes to a path you choose.

```sh
python scripts/train_tokenizer.py --data <your text file> --vocab_size 8000 --save data/tokenizers/my_tokenizer

python scripts/pretrain.py --config configs/medium.yaml --data <your text file> \
  --tokenizer data/tokenizers/my_tokenizer --epochs 5 --batch_size 4 --save_dir checkpoints/base_model

python scripts/continual_learn.py --model checkpoints/base_model/final/model.pt \
  --tokenizer data/tokenizers/my_tokenizer --data <your domain text file> --domain <domain name>

python scripts/generate.py --model checkpoints/continual/default_final/model.pt \
  --tokenizer data/tokenizers/my_tokenizer --prompt "Your prompt here" --max_tokens 100
```

`pretrain.py` writes `final/model.pt` under `--save_dir`. `continual_learn.py` writes `<adapter_name>_final/` under `--checkpoint_dir` (default `checkpoints/continual`, adapter name `default`). It trains the LoRA adapters with the replay buffer and, with `--use_ewc`, the EWC penalty. The medium config is large for a first run, so `configs/small.yaml` is the cheaper choice. `scripts/generate.py` detects a LoRA checkpoint and loads it with the adapter wrapper.

### The tokenizer

`src/tokenization/bpe_tokenizer.py` is a byte-level BPE tokenizer. It starts from the 256 byte values, so any Unicode text encodes without an unknown token. It supports batch encoding (`batch_encode_plus`) with padding (`longest`, `max_length` or none) and truncation (`longest_first`, `only_first`, `only_second` or none), and it can return character offsets for each token. The code describes those offsets as approximate, because byte-level tokens do not always line up with characters. It keeps an in-memory cache of up to 50,000 encoded words with least-recently-used eviction, and a cached table that maps bytes to characters. `src/tokenization/vocab_trainer.py` trains the vocabulary and `scripts/train_tokenizer.py` runs it.

### Python API

```python
from src.model.llm import ContinualLLM, ModelConfig
from src.continual.continual_trainer import ContinualLearner, ContinualLearningConfig
from src.tokenization.bpe_tokenizer import BPETokenizer

tokenizer = BPETokenizer.load("data/tokenizers/my_tokenizer")

config = ModelConfig(
    vocab_size=8000,
    d_model=768,
    num_layers=12,
    num_query_heads=12,
    num_kv_heads=3
)
model = ContinualLLM(config)

learner = ContinualLearner(
    base_model=model,
    config=ContinualLearningConfig(
        lora_r=8,
        replay_buffer_size=10000,
        use_ewc=True,
        device="mps"
    ),
    tokenizer=tokenizer
)

learner.learn_from_text(
    "Your specialized knowledge here...",
    domain="medical",
    importance=1.0
)

response = learner.generate("Your prompt", max_length=100)
print(response)

learner.save_checkpoint("checkpoints/my_expert")
```

Every name and argument above exists in `src/`. `device` defaults to `"mps"`; use `"cpu"` or `"cuda"` elsewhere. The configuration also turns on the brain-inspired modules described below by default.

### Motion prediction and online feedback


See [local training on Apple silicon](STREAM.md) for the checkpoint 06 and 07 data mixtures,
cross-backend checks, training and comparison commands.
See [the edge experiment](EDGE.md) for inference, voice confirmation, feedback,
the replay comparison and its limitations. Each training command creates
a new output directory. From the repository root, with the local text data
and first language checkpoint available, the main training stages are

```bash
MODEL_ROOT="<your data folder>"
TOKENIZER="$MODEL_ROOT/data/tokenizers/wikitext_8k_byte_level"
python -m scripts.train_world --local-fit --device cpu --output checkpoints/world-new
python -m scripts.ground_world --world checkpoints/world-new --tokenizer "$TOKENIZER" \
  --language checkpoints/general-next-token-07/model.pt --output checkpoints/grounded-new \
  --balance-axes --fit-query
python -m scripts.adapt_world --world checkpoints/world-new --tokenizer "$TOKENIZER" \
  --language checkpoints/general-next-token-07/model.pt --adapter checkpoints/grounded-new/language-adapter.pt \
  --data "$MODEL_ROOT/data/training/general/wikitext.txt" "$MODEL_ROOT/data/training/general/fineweb-edu.txt" \
  --replay-size 1 --output checkpoints/online-new
python -m scripts.train_reader --run online-new --tokenizer "$TOKENIZER" --output checkpoints/online-new/reader
python -m scripts.distill_planner --run online-new --tokenizer "$TOKENIZER" --output checkpoints/online-new/policy
python -m scripts.reason_edge --run online-new --tokenizer "$TOKENIZER" \
  --instruction "move left then go home" --record demo.json
python -m scripts.verify_edge demo.json
```

The motion and grounding trainers accept `--device cuda` for an available
CUDA device. The online experiment is CPU-only. Initial grounding trains a
readout over fixed models. The online stage updates the language and motion
weights after each observed action.

### Continue a local checkpoint


Run from the repository root with Python 3.12 and PyTorch 2.9. Point
`MODEL_ROOT` at the local directory holding your checkpoint, its matching
byte-level tokenizer and the UTF-8 training files. The output directory
must be new.

```bash
MODEL_ROOT="<your data folder>"
python -m scripts.continue_local \
  --checkpoint "$MODEL_ROOT/checkpoints/medium_200m/epoch_2/checkpoint.pt" \
  --tokenizer "$MODEL_ROOT/data/tokenizers/wikitext_8k_byte_level" \
  --data "$MODEL_ROOT/data/training/general/wikitext.txt" "$MODEL_ROOT/data/training/general/fineweb-edu.txt" \
  --steps 384 --length 256 --output checkpoints/general-next-token-03

python -m scripts.generate --device cpu \
  --model checkpoints/general-next-token-03/model.pt \
  --tokenizer "$MODEL_ROOT/data/tokenizers/wikitext_8k_byte_level" \
  --prompt "The history of science" --max_tokens 24
```

Each CPU step uses one sequence per input file. This updates all weights
with a fresh AdamW optimizer. The corrected pretraining objective pairs
each input with its immediate successor. Loss is averaged over valid target
tokens, including the last partial accumulation group. Earlier runs that
shifted targets twice used a different objective.

The script reserves the last 10% of each file by byte offset for evaluation,
scoring the same 32 sequences per file before training and after reloading
`model.pt`. The parent may already have seen this material. `metrics.json`
records scores, file paths, checkpoint hashes and one greedy sample. Treat
the paths and generated output as local data. Repeating the command in a
fresh directory uses the same text again.

Compare checkpoints with the same tokenizer on separate local files using
the first 32 sequences of 256 targets from each file. This reads the
checkpoints without updating them and prints a JSON comparison.

```bash
python -m scripts.compare_local \
  --tokenizer "$MODEL_ROOT/data/tokenizers/wikitext_8k_byte_level" \
  --data "$MODEL_ROOT/data/external/gutenberg/gutenberg_11.txt" \
  --checkpoints "$MODEL_ROOT/checkpoints/medium_200m/epoch_2/checkpoint.pt" \
                checkpoints/general-next-token-03/model.pt
```

### Routed experts that must earn their parameters


`scripts/train_sparse.py` continues a dense or routed checkpoint with AdamW
at a constant learning rate (betas 0.9/0.95, weight decay 0.1, gradient
norm clipped at 1, the dense trainer's settings). There is no parameter
ceiling, and no option adds experts on request. Each token still runs one
expert per layer, so total parameters can grow while active parameters stay
close to the dense model. AdamW holds two moments per parameter, so training
needs about three more copies of the weights in memory (gradients and the
two moments); the run refuses to start when that memory is not available.

When validation loss on the first `--validation-rows` of each validation
source stops improving by `--min-gain` over `--patience` validations, the
script starts a trial instead of growing. From the same weights and the same
optimizer state, on the same next batches and at the same learning rate, it
trains a candidate with one expert split into two identical copies, then a
control at the current size. The copy starts with its donor's AdamW moments,
so the split changes neither the function nor the optimizer's trajectory at
the moment it happens. A trial lasts one plateau window (`--patience` times
`--interval` steps) unless `--trial-steps` says otherwise.

Both branches are scored token by token on the next `--trial-rows` rows of
a held-out pool: `validation_wide` when the data file has it, otherwise the
validation rows after the plateau rows. The pool is interleaved by source,
must not share a row with the plateau rows, and is spent in order: a cursor
moves past each trial's rows and carries over to child runs, and a trial is
refused once the pool is used up. Stream-08's 512 wide rows cover 16 trials
of 32 rows. The candidate is kept only if all four checks pass:

- its mean paired loss improvement exceeds `--z` (2) standard errors, using
  the larger of the per-token and per-row errors;
- the improvement pays for the added parameters. By default an
  expert-sized block must beat the control by `--min-gain` over one plateau
  window, which is the improvement that would have counted as not stalled;
  the charge scales with the added parameters and with the trial length.
  `--price` sets an explicit rate in nats per token per million parameters;
- the new expert receives at least `--min-share` (half) of an even share of
  its layer's held-out tokens and differs from its donor;
- sending its tokens back to the donor raises held-out loss by more than
  `--z` standard errors.

A rejected candidate is discarded and training continues from the control,
so the trial steps still count. Each consecutive rejection doubles the
plateau length needed for the next trial, up to eight times `--patience`,
and moves the next proposal to another layer. An acceptance resets both. A
child run inherits the rejection count, the validations since the last trial
and the held-out cursor from its parent's `metrics.json`. The `trials` list
records both branches, the paired benefit and its errors at a quarter, half,
three quarters and the end of the trial (only the end decides), every number
behind the four checks, the proposal and the back-off state; `trial_status`
shows the phase, branch and step while a trial runs. A trial is refused, with
the reason recorded, when the output disk cannot hold two snapshots of the
weights and moments or free memory cannot be measured or cannot hold the
added expert.

The dense run that produces `checkpoints/general-next-token-08` trains on
every row of stream-08, so this continuation reuses rows. Its `model.pt` is
the best validation step: rows from `8 * best_step` (in that run's
`status.json`) onward were never seen by those weights. Pass that number as
`--offset` when at least 4,096 rows (512 steps of 8) remain before row
196,608; otherwise pass `--offset 0`.

```bash
python -m scripts.train_sparse --parent checkpoints/general-next-token-08/model.pt \
  --tokenizer checkpoints/minimac-13/tokenizer --data data/stream-08/batches.pt \
  --output checkpoints/minimac-14 --steps 512 --rows 8 --interval 32 \
  --validation-rows 32 --trial-rows 32 --offset OFFSET
```

After saving, every tensor in `model.pt` and in the reloaded model must be
bit-identical to the trained model, both configs must match and the reloaded
embeddings must stay tied. Logits on a fixed probe must agree within 1e-5 of
the largest logit. On Apple Accelerate a one-row matrix product rounds
differently depending on where the weights sit in memory, which moves the
logits by about 2.5e-5. A token that is alone in its expert takes that path.

### Other small tools

- Local programming completions: see [the optional programming adapter](CODE.md) for answer-only training, held-out results and replay. A previous comparison included binary content from a damaged Stack Overflow capture. Disregard that source and the combined external score. New evaluations isolate Gutenberg volume 11.
- Two-input sensor formulas: see [the formula decoder](FORMULAS.md) for the small arithmetic model, example-based selection, training instructions and the reproducible comparison with adapter 08. Its output is an untrusted JSON suggestion. The tool never executes generated Python or sends commands to hardware.

`scripts/train_stream.py` and `scripts/prepare_stream.py` run the MLX training described in [STREAM.md](STREAM.md).

## Real-time learning

The record is `checkpoints/online-language-07/metrics.json`, and the "Measured results" section of [EDGE.md](EDGE.md) reports it with the language and motion-question tables.

- 320 online updates, one after each observed simulated movement.
- Median 12.3 ms per update (95th percentile 15.4 ms). From feedback to the next decision the median was 18.2 ms and the 95th percentile 87.4 ms.
- The simulated control lag was set to 0.6 and later changed to 0.2. After that change the mean 12-step position error fell from 0.181 to 0.0079.
- General next-token accuracy on 16,384 tokens was 35.71% before and after. Loss rose from 3.5453 to 3.5455, which is 0.0045%.
- What was updated: 932,612 parameters, the sum of `parameters_changed` in the record. They are the last attention output projection and the final normalisation of the 190.7M language model, the grounding adapter, part of the motion network and the lag estimate.

What this is not: it ran on the dense 190.7M parent, on a simulated two-axis mover. It did not run on the 1B MiniMac-13 or in the city simulator. The timings exclude audio, hardware and communications and are not a real-time guarantee. The comparison records `online-replay-0`, `online-replay-1`, `online-replay-32` and `adaptive-02` use a different parent with 29.0% accuracy and show the same pattern, with accuracy within 0.03 points before and after.

## Continual learning and brain-inspired modules

This is the project's original code. The measured result is the real-time learning above, which used a different, local-update path (`src/continual/online_world.py`). The separate LoRA, EWC and replay trainer (`ContinualLearner`) adapts a model to new text with low-rank adapters, an experience buffer and an EWC penalty. Forgetting has not been measured for it: the integration tests check that it runs, that the EWC loss is reported and that the replay buffer keeps its items, and `docs/continual_learning_demo.md` lists measuring forgetting as a next step. It has no baseline comparison here, so no result is claimed for the modules below either. The MiniMac runs do not use any of it. `ContinualLearningConfig` turns most of it on by default.

One adapter per domain: each `ContinualLearner` wraps the base model in one named LoRA adapter (`adapter_name`, set with `--adapter_name` in `scripts/continual_learn.py`) and trains only that adapter, with the base weights frozen. A second domain is a second run with a different adapter name over the same base. Each adapter is saved on its own as `adapter.pt`. The `domain` label passed to `learn_from_text` tags replay items. `MultiAdapterLoRAModel` in `src/lora/lora_model.py` can hold several adapters on one base and switch between them, and it is used in `tests/unit/test_lora.py` but not by `ContinualLearner`. For `configs/medium.yaml` at the default rank of 16, applied to the query, key, value and output projections and the three feed-forward matrices, one adapter has 4,882,432 trainable parameters (counted by building the model on the meta device), against 190,698,368 in the base.

| Module | What it does |
| --- | --- |
| `src/lora/lora_layer.py`, `lora_model.py` | Low-rank adapters added to the attention and feed-forward projections, with the base weights frozen. Adapters can be saved, loaded and merged. |
| `src/lora/liquid_lora.py` | LoRA whose weights evolve with liquid time constants, so adaptation and consolidation run at different speeds. |
| `src/continual/continual_trainer.py` | `ContinualLearner`, which joins the pieces below. |
| `src/continual/experience_replay.py` | A buffer of past examples mixed into each batch, with uniform, importance and reservoir sampling. |
| `src/continual/ewc.py` | Elastic weight consolidation: a Fisher-weighted penalty on moving weights that mattered for earlier data. |
| `src/neurobio/neuromodulation.py` | Dopamine-like scaling of the learning rate from prediction error, serotonin-like balance of stability and plasticity, acetylcholine-like attention gating, and an arousal signal. |
| `src/neurobio/homeostasis.py` | Homeostatic plasticity: adaptive thresholds keep each unit near a target activation rate (default 10%) to prevent dead units. |
| `src/neurobio/dendritic.py` | Dendritic layers: several branches compute semi-independently and are gated and summed. |
| `src/neurobio/hippocampal_memory.py` | Pattern separation by sparse encoding (default 2% active) and pattern completion from partial cues, used to choose what to replay. |
| `src/neurobio/sleep_consolidation.py` | Offline replay of stored memories with noise, Hebbian strengthening and pruning. |
| `src/neurobio/autonomous_learning.py` | A learning-rate controller driven by prediction error, gradient statistics, uncertainty, past success and a metabolic cost term, with an optimizer that uses it. |
| `src/neurobio/predictive_coding.py`, `src/model/predictive_transformer.py` | Layers that learn from hierarchical prediction errors, and a transformer block that uses them. |
| `src/neurobio/eprop_optimizer.py` | Eligibility-propagation optimizer, a local three-factor learning rule. |
| `src/neurobio/liquid_dynamics.py` | Liquid time-constant cells and layers with adaptive time constants. |
| `src/neurobio/working_memory.py` | A small capacity-limited memory with gated writes (default 7 items). |
| `src/model/vision_encoder.py`, `multimodal_attention.py`, `src/continual/multimodal_trainer.py` | Code for images and text together. |

## Repository layout

| Path | What it holds |
| --- | --- |
| `scripts/world_lab.py`, `scripts/world_lab.html` | The simulator server and page |
| `scripts/*.js` | The simulator's modules: cities, flight, delivery, dispatch, energy, people, sky, weather, music, Observatory |
| `scripts/index_city.py`, `scripts/index_places.py`, `scripts/index_scenery.py` | Build city layers, the place gazetteer and scenery from OpenStreetMap data |
| `assets/cities/` | The committed layers for 36 cities and their index |
| `assets/blender/` | Blender builders for the 3D models |
| `src/model/` | The transformer, mixture of experts and growth code |
| `src/continual/`, `src/lora/`, `src/neurobio/` | Continual learning, adapters and brain-inspired modules |
| `configs/` | The small, medium and large model configurations |
| `scripts/train_*.py`, `scripts/pretrain.py`, `scripts/grow_minimac.py` | Training and growth |
| `tests/` | JavaScript tests in `tests/unit/*.test.mjs`, Python tests in `tests/unit/` and `tests/integration/` |

## Tests

JavaScript, with Node:

```sh
node --test tests/unit/*.test.mjs
```

With Three.js, the built models and `assets/places.json` in place, all 543 JavaScript tests pass (15 December 2026). In a bare clone many files fail because those inputs are missing.

Python, as configured in `pyproject.toml` (`testpaths = ["tests"]`):

```sh
python -m pytest
```

The page with the model, in Chrome with Playwright and the MiniMac-13 web package, against a running simulator: `PORT=<port> node scripts/verify_minimac.cjs` opens the page as a visitor does, waits for a pass on a real order and a lesson from a real delivery, opens the page again and checks that the lessons came back.

The decisions, the same way, against a simulator started with `--thoughts <directory>`: `PORT=<port> THOUGHTS=<directory> node scripts/verify_decisions.cjs` opens Chicago at four times speed, opens the latest decision in the Observatory, waits for its trip to end and its outcome to appear, checks that the server's file holds the decision and the outcome, reloads, and opens the same decision from the Flight Record. It presses Escape wherever the focus is and checks that it closes the decision first, then the panel, and only then stops the fleet, and that a held Escape never stops it. Last it clicks places on the map until one is called off by the next, and checks that a place called off and a place reached read the same in the keeper, the line and the decision. `SHOTS=<directory>` keeps a screenshot of each step.

The Python tests need PyTorch and pytest, and some read the built models. `requirements-dev.txt` lists the test and tooling packages.

## Installation

```sh
git clone https://github.com/DrDrewCain/MiniNeuroModel.git
cd MiniNeuroModel
pip install -r requirements.txt
```

Python 3.12 is the version the project uses. `requirements.txt` is a long list written for the original language-model work and is heavier than the simulator needs, which uses only Python 3 and NumPy. `requirements-mlx.txt` pins MLX for the Apple Silicon training runs, `requirements-edge.txt` pins the CPU kit used by [EDGE.md](EDGE.md), and `requirements-dev.txt` lists the test and tooling packages. The simulator also needs the files described under "What a fresh clone needs".

More detail: [CITIES.md](CITIES.md) for city layers, [assets/MODELS.md](assets/MODELS.md) for the 3D models and [STREAM.md](STREAM.md) for the MLX training runs.

## Data, licences and credits

- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the ODbL 1.0. Every city layer carries this credit.
- Weather data by [Open-Meteo](https://open-meteo.com/), licensed CC BY 4.0, fetched only by the local server and never by the page.
- Drone flight power is calibrated on Rodrigues, T. A. et al., *Data Collected with Package Delivery Quadcopter Drone*, Carnegie Mellon University [KiltHub](https://doi.org/10.1184/R1/12683453) (2020), doi:10.1184/R1/12683453, licensed CC BY 4.0. Only a per-flight summary is committed.
- [Three.js](https://threejs.org/) 0.169.0 renders the scene. It is MIT licensed, Copyright 2010-2024 Three.js Authors. It is not committed here.
- Place names come from [GeoNames](https://www.geonames.org/) (CC BY 4.0) when you build the gazetteer.
- The Public Sans font in `assets/fonts/` is under the SIL Open Font License, with its text in `assets/fonts/publicsans-OFL.txt`.
- `assets/NOTICE.open-models.md` lists third-party meshes. It currently lists none.

## References

Used in the code today:

- Su et al., "RoFormer: Enhanced Transformer with Rotary Position Embedding", 2021. Rotary position embeddings, `src/model/embeddings.py`.
- Ainslie et al., "GQA: Training Generalized Multi-Query Transformer Models from Multi-Head Checkpoints", 2023. Grouped-query attention, `src/model/attention.py`.
- Shazeer, "GLU Variants Improve Transformer", 2020. SwiGLU, `src/model/feedforward.py`.
- Zhang and Sennrich, "Root Mean Square Layer Normalization", 2019. RMSNorm, `src/model/normalization.py`.
- Shazeer et al., "Outrageously Large Neural Networks: The Sparsely-Gated Mixture-of-Experts Layer", 2017. Routed experts, `src/model/sparse.py`.
- Chen, Goodfellow and Shlens, "Net2Net: Accelerating Learning via Knowledge Transfer", 2015. Function-preserving widening, `scripts/grow_minimac.py`.
- Hu et al., "LoRA: Low-Rank Adaptation of Large Language Models", 2021. `src/lora/`.
- Kirkpatrick et al., "Overcoming catastrophic forgetting in neural networks", 2017. `src/continual/ewc.py`.
- Rolnick et al., "Experience Replay for Continual Learning", 2019. `src/continual/experience_replay.py`.

Direction of current work, not implemented:

- LeCun, "A Path Towards Autonomous Machine Intelligence", 2022.
- Assran et al., "Self-Supervised Learning from Images with a Joint-Embedding Predictive Architecture" (I-JEPA), 2023, arXiv 2301.08243.
- Assran et al., "V-JEPA 2: Self-Supervised Video Models Enable Understanding, Prediction and Planning", 2025, arXiv 2506.09985.
- Balestriero and LeCun, "LeJEPA: Provable and Scalable Self-Supervised Learning Without the Heuristics", 2025, arXiv 2511.08544.

## License

MIT, see [LICENSE](LICENSE).

## Contact

- [Issues](https://github.com/DrDrewCain/MiniNeuroModel/issues)
- [Discussions](https://github.com/DrDrewCain/MiniNeuroModel/discussions)
