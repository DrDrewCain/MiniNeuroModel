# MiniNeuroModel

MiniMac is a small language model built from scratch, and this repository also holds a browser simulator of an autonomous delivery fleet that the model is meant to learn from and eventually run in. The project began as MiniMacLLM, a small language model with continual learning on Apple Silicon, and the repository still contains that code.

The model is a language model so far and has not been trained on the simulator yet.

The simulator is a simulation only, and unarmed: the machines deliver, survey and find things.

## Status

Works today:

- The simulator runs in a browser from a local Python server, with real cities, drones, rovers, people, traffic, day and night, and weather, once Three.js and the built 3D models are in place (see below).
- A 190,698,368 parameter language model, trained with MLX on Apple Silicon.
- MiniMac-13, that model grown into a mixture of experts and trained for only 24 steps since.
- Two small separate models: one that predicts a rover's motion and one that copies a beam planner.

In progress, with no results yet:

- Training MiniMac as a JEPA-style world model on trips from the simulator.
- Running the model inside the browser simulator.
- Machines reacting to the weather. `scripts/weather_physics.js` holds the design figures and has tests, but nothing calls it yet.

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

Architecture: a decoder-only transformer with rotary position embeddings, grouped-query attention, RMSNorm and SwiGLU feed-forward layers, in `src/model/llm.py`. The MiniMac variant replaces each SwiGLU layer with several experts and a router that sends each token to one expert (`src/model/sparse.py`).

| Model | Parameters | Record | Result |
| --- | --- | --- | --- |
| Base language model | 190,698,368 | `checkpoints/general-next-token-01/metrics.json` (parameter count), `checkpoints/general-next-token-08/metrics.json` (run) | 40.40% next-token validation accuracy after 24,576 steps and 50.3M tokens, MLX backend |
| MiniMac-13 | 1,009,661,184 (about 190.8M active per token) | `checkpoints/minimac-13/metrics.json` | 35.94% to 35.99% validation accuracy over 24 steps on 12,288 tokens of text |
| world-02 | 11,410 weights | `checkpoints/world-02/metrics.json` | Predicts a rover's position and velocity (`src/model/world.py`) |
| planner-06 | 5,577 weights | `checkpoints/planner-06/metrics.json` | A copy of a beam planner |

MiniMac-13 is the base model grown into 101 routed experts with top-1 routing across 16 layers, written by `scripts/train_sparse.py` using `src/model/growth.py` and `src/model/sparse.py`. The record shows growth to 100 experts at step 0 and a 101st at step 12, after a validation plateau, with the parent's top token matched at 256 of 256 probe positions each time. It was grown from the run before general-next-token-08, so the 40.40% figure belongs to the base model and not to MiniMac-13. After growth it was trained for only 24 steps, which moved validation accuracy from 35.94% to 35.99%.

The record marks `reload_match` and `eligible` as false. The reloaded model's logits differed by at most 2.5e-05 and it scored the same 35.99% on validation. Why the record carries those flags has not been worked out. Treat MiniMac-13 as an experiment, not a release.

`scripts/grow_minimac.py` is a second, separate route: it widens a dense model to twice the width with its outputs preserved. Its record, `checkpoints/minimac-12/growth.json`, shows a model of 1,001,629,440 parameters.

In progress: training MiniMac as a JEPA-style world model on trips from the simulator. It predicts in latent space with an action-conditioned predictor, keeps the mixture of experts and adds experts only when they lower held-out error. Running the model in the browser is the other half of that work. Neither is finished and there are no results to report.

Scripts for the language-model side are `scripts/train_tokenizer.py` (byte-level BPE), `scripts/pretrain.py` (PyTorch pretraining), `scripts/prepare_stream.py` and `scripts/train_stream.py` (the MLX runs). [STREAM.md](STREAM.md) describes the MLX runs. The training text is not in the repository, so all of these need data you supply.

The original continual-learning code is still in `src/`: LoRA adapters (`src/lora/`), elastic weight consolidation (`src/continual/ewc.py`), an experience replay buffer (`src/continual/experience_replay.py`) and `scripts/continual_learn.py`. The MiniMac runs above do not use it.

## Repository layout

| Path | What it holds |
| --- | --- |
| `scripts/world_lab.py`, `scripts/world_lab.html` | The simulator server and page |
| `scripts/*.js` | The simulator's modules: cities, flight, delivery, dispatch, energy, people, sky, weather, music, Observatory |
| `scripts/index_city.py`, `scripts/index_places.py`, `scripts/index_scenery.py` | Build city layers, the place gazetteer and scenery from OpenStreetMap data |
| `assets/cities/` | The committed layers for 36 cities and their index |
| `assets/blender/` | Blender builders for the 3D models |
| `src/model/` | The transformer, mixture of experts and growth code |
| `src/continual/`, `src/lora/`, `src/neurobio/` | Continual learning, adapters and brain-inspired experiments |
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

The Python tests need PyTorch and pytest, and some read the built models. `requirements-dev.txt` lists the test and tooling packages.

## Dependencies

Python 3.12 is the version the project's documents use. `requirements.txt` is a long list written for the original language-model work and is heavier than the simulator needs. `requirements-mlx.txt` pins MLX for the Apple Silicon training runs, and `requirements-edge.txt` pins the CPU kit used by [EDGE.md](EDGE.md).

More detail: [CITIES.md](CITIES.md) for city layers, [assets/MODELS.md](assets/MODELS.md) for the 3D models and [STREAM.md](STREAM.md) for the MLX training runs.

## Data, licences and credits

- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the ODbL 1.0. Every city layer carries this credit.
- Weather data by [Open-Meteo](https://open-meteo.com/), licensed CC BY 4.0, fetched only by the local server and never by the page.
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
