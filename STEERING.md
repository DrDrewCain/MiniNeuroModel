# Steering pilot

The route search plans smooth curved routes, but the small online model in the lab only sees 24 sonar ranges and does none of the navigating. The steering pilot is a small policy that chooses the robot's next move from what the robot itself senses. It learns in real time from the curved route search, one step at a time. Everything here is simulation. Nothing drives hardware.

## What the pilot sees and does

Every step, the pilot picks one of the eight moves the search uses. Moves are identified by their queue codes:

| Code | Move |
|---|---|
| 0 | forward one step |
| `ARC` (-9), `ARC-1` (-10) | gentle arc left or right, 22.5° while moving one step |
| `ARC-2` (-11), `ARC-3` (-12) | tight arc left or right, 45° while moving one step |
| 1, 2, 3 | turn in place: left 22.5°, right 22.5°, right 45° |

Arcs and in-place turns are separate classes even where the simulator logs the same action name for both.

All inputs are egocentric:

- The 24 sonar ranges. They enter as 24 near-obstacle values (1 at 0.3, 0 beyond 1.5) and 24 scaled ranges.
- Optionally, five swept-clearance values computed from those same ranges. For each moving class, the pilot places the sonar returns in its own frame and measures how close the robot's position halfway through and at the end of that move would come to them. This is a function of the 24 ranges only. The chosen pilot does not use these values (see Results).
- The dock's bearing relative to the heading, as 16 overlapping 22.5° sectors.
- The dock's distance, as two scaled values.
- The robot's own last two executed moves, one-hot.

There is no map, crate position, absolute position, step counter, scenario name, seed or search output among the inputs. Dock bearing and distance stand in for what a real robot would get from a dock-marker detector or from odometry relative to a known dock pose. The lab's camera detector already finds the dock marker in synthetic frames, but it is not wired in here.

The pilot is a softmax over the eight moves. The linear version has one weight row per move. The non-linear version adds one tanh hidden layer. The forward pass and update are pure Python standard library and deterministic.

### Online update

After each decision, the label is the teacher's move code for that state. The update is one normalised softmax gradient step. The step is scaled by the rate divided by one plus the squared length of the input, and weights are clipped to ±8. The hidden layer's back-propagated error is clipped to ±1. One label gives exactly one update and one revision. `state()` and `restore()` reject wrong keys, shapes, types (including `True` for a number), NaN and infinite values, and values outside the bounds. `decide()` rejects malformed observations.

### Safety layer

A move that would collide is never executed. Before executing, the simulator's own collision check (`advance()` returning no pose) vetoes the pilot's first choice. The pilot's next-best feasible move by its own ranking runs instead, and the veto is counted. An in-place turn is always feasible, so a feasible move always exists. This layer is a bumper, not a search.

## Real-time training

`scripts/steering_school.py` generates synthetic layouts one after another and drives them. There is no dataset, no epoch, no shuffling and no second pass. On every step:

1. The pilot scores the current observation and records its choice. It has not seen the label.
2. The teacher's move for that exact state is the label. The teacher is `glide()` from the current pose. The label is the first code of its route. While the executed move equals the teacher's next code, the school keeps following the planned route for labels. It replans only after a deviation.
3. The executed move is the pilot's choice, after the safety layer, with a probability that rises with its recent agreement. Otherwise it is the teacher's move. A seeded generator decides each step, so a run is reproducible. The probability is 0 for the first 100 steps. After that it is `(agreement − 0.3) / 0.5`, clipped to [0, 1], with agreement measured over the last 400 steps.
4. The pilot's weights are updated once with the label, before the next decision.

Prequential agreement scores the pre-update choice. The teacher labels every visited state, whoever drives. Labels come only from the teacher's queue codes. They never come from the pilot's own choices or from logged action names. The search's docking codes (`ARRIVE`, `ALIGN`, `APPROACH`) are not pilot moves. The pilot's job ends within the dock radius (0.42). The fixed final-approach controller (`landing()`) then finishes, and the run records whether that approach needed an in-place alignment. A route has at most 240 steps.

Training layouts cycle through the four layout families with seeds from 100000 upwards. Validation uses seeds 1000 to 1015 and the final test uses seeds 0 to 15, so the training seeds are disjoint from both. Each training layout gets a random start heading in 22.5° steps. Half of them get a random start cell with a reachable goal at least four cells away. Each layout is mirrored left-right and front-back independently, with probability one half each. The teacher always plans on the mirrored geometry, and labels are never flipped. The pilot's move set is not mirror-symmetric, because there is no in-place 45° left turn.

Every finished route appends one flushed line to `telemetry.jsonl`. The line holds the route index, scenario, seed, variant, steps, prequential agreement, the share of steps the pilot executed, vetoes, whether it reached the dock, the weight revision, the takeover probability, teacher calls and time, and wall-clock time.

## Audit and replay

`audit.json` holds the following:

- the config, including SHA-256 digests of the simulator, scenario, sensor model and pilot sources and the teacher's sonar weights
- the initial and final pilot states
- one record per route, without wall-clock time or per-step sensor data
- a hash chain over those records, whose genesis is the hash of the config and initial state
- checkpoint digests
- totals

`--verify` checks the chain, re-runs the whole stream from the config and requires the same records, chain, checkpoints, totals and final weights bit for bit. A changed config breaks the genesis hash. A changed record breaks its hash. A changed weight fails the replay. If a source file has changed since the run, verify says so before replaying.

## Commands

Run from the project root with Python 3.12. Outputs go under `bench-runs/edge-live-20261213/steering/`.

```sh
python3 -m scripts.steering_school --routes 16 --no-sweep --output RUN          # tiny run
python3 -m scripts.steering_school --routes 200 --no-sweep \
    --checkpoints 8,16,32,64,96,128,160 --output RUN                             # the chosen full run
python3 -m scripts.steering_school --curve RUN --jobs 3                         # validation curve over checkpoints
python3 -m scripts.steering_school --choose RUN_A RUN_B ...                     # model choice from validation
python3 -m scripts.steering_school --validate RUN --jobs 3                      # final pilot and baselines, validation
python3 -m scripts.steering_school --final-test RUN --jobs 3                    # benchmark layouts, refuses to repeat
python3 -m scripts.steering_school --verify RUN/audit.json                      # replay and compare
python3 -m scripts.steering_school --bench RUN                                  # decide and update timing
```

The tiny run took 157 s at a load average of about 330 (60 s at about 15), and its `--verify` took 45 s. The full run took 35 min at a load average of 110 to 230, with other jobs running on the machine.

`--hidden H` adds a hidden layer, `--memory K` sets the number of remembered moves, `--no-sweep` drops the swept-clearance inputs and `--rate` sets the step size. `--choose` takes the best mean validation reach over the checkpoints from 96 to 200 routes. It then picks the smallest model whose mean lies within the best run's own spread over those checkpoints, with fewer route pivots as the tie-break.

## Results

All results are simulation. The candidate runs share one stream config: the same seeds, layouts and variety, 200 routes and rate 0.5. The pilot drives alone in evaluation, with no call to the search, learning off (weights hash-checked before and after), the safety layer on and a cap of 240 steps. "Route pivots" are in-place turns after the robot first moved. They are split into the pilot's own first choice and the safety layer's fallback. "Vetoed steps" counts steps where the first choice would have collided. "Rejected moves" counts every candidate the safety layer passed over.

### Model choice (validation, 64 layouts, seeds 1000 to 1015)

| Run | Hidden | Memory | Sweep | Weights | Reach at 96, 128, 160, 200 routes | Mean | Route pivots at the same points | Mean |
|---|---:|---:|---|---:|---|---:|---|---:|
| linear-m0-200 | 0 | 0 | yes | 576 | 15, 47, 8, 25 | 23.8 | 8461, 1690, 9398, 7141 | 6673 |
| **linear-nosweep-200** | 0 | 2 | no | **664** | 44, 41, 42, 47 | **43.5** | 2135, 3272, 3795, 1480 | 2671 |
| linear-200 | 0 | 2 | yes | 704 | 19, 53, 18, 42 | 33.0 | 6704, 1107, 6465, 3814 | 4523 |
| mlp16-200 | 16 | 2 | yes | 1544 | 27, 24, 20, 51 | 30.5 | 6576, 7217, 5005, 1256 | 5014 |

The chosen pilot is linear, remembers two moves, has no swept-clearance inputs and has 664 weights. It had the best mean and by far the smallest spread. The 16-unit hidden layer bought nothing over the linear pilot with the same inputs. That comparison was made with the sweep inputs on, so the chosen inputs have no hidden-layer counterpart. Each config is a single run. With the sweep inputs, removing the move memory cut the mean reach from 33.0 to 23.8. The sweep inputs looked best in a 60-route exploration (54 of 64 at the end, `explore/`). The first calibration run in `explore/` predates the `sweep` key, so the current code cannot restore its checkpoints. Over 200 routes they made the pilot less stable, so they were dropped. The exploration also set the rate. With the sweep inputs, the mean reach over its last three checkpoints was 50 of 64 at rate 0.5 against 41.7 at rate 0.2.

### Learning curve of the chosen run (validation)

| Training routes | Reach | Exact dock | Timeouts | Route pivots (chosen + fallback) | Vetoed steps per route | Rejected moves per route | Steps vs teacher |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 0 | 20/64 | 20 | 44 | 3094 (0 + 3094) | 64.77 | 280.62 | 1.924 |
| 8 | 44/64 | 44 | 20 | 850 (427 + 423) | 10.38 | 19.22 | 1.929 |
| 16 | 26/64 | 26 | 38 | 4196 (963 + 3233) | 51.33 | 60.08 | 1.783 |
| 32 | 25/64 | 25 | 39 | 4588 (3621 + 967) | 16.58 | 17.48 | 1.573 |
| 64 | 53/64 | 53 | 11 | 557 (296 + 261) | 5.81 | 10.52 | 1.713 |
| 96 | 44/64 | 44 | 20 | 2135 (475 + 1660) | 27.88 | 47.47 | 1.757 |
| 128 | 41/64 | 41 | 23 | 3272 (1021 + 2251) | 37.41 | 61.34 | 1.527 |
| 160 | 42/64 | 42 | 22 | 3795 (1068 + 2727) | 44.47 | 60.12 | 1.620 |
| 200 | 47/64 | 47 | 17 | 1480 (1023 + 457) | 9.98 | 15.22 | 1.619 |

On validation, the teacher reaches 64 of 64 layouts with no route pivots. The untrained pilot reaches 20 of 64 and the hand-written reactive rule 4 of 64. At 200 routes the pilot reached maze 3/16, gates 16/16, cargo 13/16 and aisles 15/16.

### Final test (the 64 benchmark layouts, seeds 0 to 15, evaluated once)

| Driver | Layouts | Reach | Exact dock | Timeouts | Vetoed steps / rejected moves per route | Route pivots (chosen + fallback) | Start pivots | Aligned at dock | Steps vs teacher |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| pilot | maze | 6/16 | 6 | 10 | 24.06 / 32.06 | 727 (397 + 330) | 11 | 5 | 2.056 |
| pilot | gates | 13/16 | 13 | 3 | 25.50 / 35.75 | 583 (214 + 369) | 13 | 11 | 1.731 |
| pilot | cargo | 16/16 | 16 | 0 | 4.81 / 7.69 | 150 (107 + 43) | 15 | 14 | 2.128 |
| pilot | aisles | 14/16 | 14 | 2 | 13.44 / 20.00 | 316 (123 + 193) | 8 | 9 | 2.152 |
| **pilot** | **overall** | **49/64** | **49** | **15** | **16.95 / 23.88** | **1776 (841 + 935)** | 47 | 39 | 1.966 |
| untrained | overall | 16/64 | 16 | 48 | 69.19 / 300.92 | 3346 (0 + 3346) | 24 | 16 | 1.918 |
| reactive rule | overall | 2/64 | 2 | 62 | 228.39 / 1135.00 | 14443 (10 + 14433) | 72 | 0 | 0.957 |
| teacher | overall | 64/64 | 64 | 0 | 0 / 0 | 0 | 78 | 0 | 1.000 |

The final weights are one draw from the validation spread above, where late checkpoints reached 41 to 47 of 64. Every arrival docked exactly after the fixed approach. 39 of the 49 arrivals needed an in-place alignment first, because the pilot often arrives inside the radius facing past the dock. Routes that arrived took 1.97 times the teacher's steps on the same layouts. They still made 10.5 in-place turns each after setting off (median 8). Only 11 of the 49 had none. The teacher made none.

Per-scenario baselines on the test layouts:

- **untrained:** maze 0/16, gates 0/16, cargo 0/16, aisles 16/16
- **reactive rule:** maze 0/16, gates 0/16, cargo 1/16, aisles 1/16
- **teacher:** 16/16 everywhere

### Failing test layouts

| Layout | What happened | Closest to dock | Grid cells left |
|---|---|---:|---:|
| maze 0 | wandered until the step cap, with bursts of in-place turns | 4.17 | 23 |
| maze 1 | spun in place (sharp right, left, left, repeating) | 2.10 | 24 |
| maze 2 | wandered until the step cap, short of the dock | 3.36 | 5 |
| maze 4 | loop of arcs and turns in one area | 2.00 | 30 |
| maze 5 | repeating loop of arcs, forward steps and in-place turns | 2.20 | 9 |
| maze 7 | wandered until the step cap | 2.01 | 29 |
| maze 10 | loop | 4.41 | 22 |
| maze 11 | loop, never approached the dock | 6.84 | 28 |
| maze 13 | wandered until the step cap | 2.10 | 25 |
| maze 15 | wandered until the step cap | 2.03 | 20 |
| gates 3 | spun in place | 8.52 | 28 |
| gates 4 | spun in place | 6.60 | 28 |
| gates 9 | wandered until the step cap | 2.21 | 30 |
| aisles 2 | came within 0.58 of the dock and never closed the last gap | 0.58 | 6 |
| aisles 5 | spun in place | 4.38 | 9 |

In most maze and gates failures the pilot came within about 2 scene units of the dock in a straight line while 20 to 30 grid cells remained by path. That pattern suggests it heads for the dock's bearing and is blocked by a wall in between, but the geometry of each layout was not inspected. In four layouts the pilot fell into a three-move cycle of in-place turns with zero net rotation: right 45°, left 22.5°, left 22.5°. Those four routes account for 795 of the 1776 route pivots. The cycle is not caused by the move memory, because the memoryless variant (linear-m0-200) falls into it too, in up to 49 of 64 validation routes at one checkpoint.

### Stream facts (chosen run)

- **Training stream:** 200 routes and 11,908 labelled steps, one update each. The pilot executed 8,672 steps (72.8%); the teacher drove the rest.
- **Teacher and timing:** 2,758 calls to the teacher. Wall-clock was 2,099 s. The teacher took 2,062 s of that, and everything else (sensing, the pilot, the safety layer and the update) took 37 s. That is 5.7 updates per second overall and about 320 per second excluding the teacher.
- **Agreement:** 0.669 prequential.
- **Labels:** forward 6,289; gentle arcs 1,565 and 547; tight arcs 895 and 1,259; in-place turns 512, 250 and 591. 1,176 labels (9.9%) were in-place turns after the robot had moved, and every one came from a replan.
- **Pilot size and speed:** 664 weights, 5.2 KiB as float64. With `--bench`, taking the best of nine rounds over 480 recorded observations at a load average of about 350, one decision took 63 µs (median 71) and a decision plus update 162 µs (median 177) on this machine. The linear pilot with sweep inputs took 129 and 248 µs, and the 16-unit hidden layer 196 and 424 µs. The simulated sonar scan took about 0.65 ms.

### What the teacher artifact costs (what-if, not shipped)

`whatif_moving_teacher.py` reruns the linear-200 config with one change to a scratch copy of `glide()`: once the robot has moved from its start position, in-place turns cost the moving price. The seeds, layouts and pilot are unchanged.

| Teacher | Mid-route turn labels | Reach at 8, 16, 32, 64, 128, 200 routes | Route pivots at the same points |
|---|---:|---|---|
| `glide()` as shipped (linear-200) | 1,409 of 12,188 (11.6%) | 21, 45, 40, 49, 53, 42 | 2228, 786, 2475, 804, 1107, 3814 |
| `glide()` with the moving flag | 826 of 13,298 (6.2%) | 41, 55, 49, 47, 51, 52 | 1225, 713, 587, 698, 1402, 360 |

The what-if run has no snapshots at 96 or 160 routes, so the table uses only the checkpoints both runs share. On those, the corrected teacher's pilot ranged from 41 to 55 of 64 and the shipped teacher's from 21 to 53. The shipped run also dropped to 19 and 18 at 96 and 160, where the what-if was not measured. The clearer signals are the halved share of mid-route turn labels and the spin cycle described under the failing layouts. That cycle appeared in 0 to 10 validation routes per checkpoint with the corrected teacher, against up to 34 with the shipped one. This is one run per arm. It supports the proposed `glide()` change but does not measure its effect precisely. Even the corrected teacher turns in place when no arc fits, so some mid-route turn labels remain.

## Limits of this evidence

- **No map, no memory of place.** The pilot has no map and no memory of where it has been, only its last two moves. Without a map it cannot reliably back out of a dead end it has never seen, so maze failures are expected and are listed above. No map input, search or place memory was added to rescue the number.
- **Teacher artifact.** `glide()` prices in-place turns at the at-rest cost whenever it starts from an empty path, which every replan does. After a deviation, the teacher can label an in-place turn even though the robot is moving. The labels were not filtered or relabelled. The school counts them as `moving_pivot_labels` and `replan_pivot_labels`. A what-if run with a scratch copy of `glide()` that prices those turns at the moving cost is reported separately. It is evidence for the proposed change, not a candidate. Its audit cannot pass `--verify`, because the shipped teacher is `glide()`. The script is `bench-runs/edge-live-20261213/steering/whatif_moving_teacher.py`.
- **Seed-disjoint is not layout-disjoint for gates.** The gates generator has only 16 wall configurations. Among the 200 training routes, 13 of the 16 validation gates layouts and all 16 test gates layouts share their walls with some training layout, mirrored or not. Start, goal and heading still differ. For aisles the overlap is 2 of 16 validation layouts and none of the test layouts. Maze and cargo have none.
- **Online noise.** The pilot keeps learning at a constant rate, so its validation result moves between checkpoints. The final test evaluates one snapshot. The validation spread over late checkpoints is printed beside it.
- **Dock sensing is assumed.** Bearing and distance to the dock are given exactly. A real marker detector or odometry would add noise and dropouts.
- **The final approach is fixed.** "Exact dock" means the fixed `landing()` controller finished from wherever the pilot stopped inside the radius.

## Using the pilot in the live room

Nothing below is implemented. These are the changes the 3D room would need to drive with the pilot while it learns.

- **`robot_world.py`, `glide()`:** add a `moving` flag so that pivots are priced at the moving cost once the robot has moved. The line would become `resting = not moving and all(1 <= code <= 3 for code in path)`. Today every replan starts with an empty path, so the search prices in-place turns at the cheap at-rest cost after any deviation. The school counts this as `replan_pivot_labels`. `World.command("auto")` should pass `moving` too.
- **`robot_world.py`, `World`:**
  - Add a pilot queue code, for example `PILOT = -13`, distinct from `ARC..ARC-3` and the docking codes. Queue it like `-1` is queued for the sonar model today, and resolve it at tick time from the current observation.
  - In `tick()`, a `PILOT` entry runs `sense` → `decide` → the safety layer → `advance`.
  - Keep a cached teacher plan in `World`. Take the label from its first code, then replan only after a deviation.
  - When learning is on, call `learn(decision, label)` exactly once.
  - Log the pilot's ranking and probabilities, the teacher's code as the label, the executed code, the veto count, and the pilot revision before and after. The log must never take the label from the executed move or the action name.
  - When the robot is within the dock radius, queue `landing()`.
- **Audit (`World.audit()`, `scripts/verify_world.py`):**
  - Bump the schema to `minimac.world.v5`, adding `steering_initial`, `steering_final` and the log index where pilot driving began.
  - `check_world` would replay pilot steps by re-deciding from the restored pilot, recomputing each label with `glide()` and re-applying each update. A v4 audit should still verify unchanged.
- **`scripts/robot_lab.py`:** add a `--steering` checkpoint argument and a `/steering.json` weights download.
- **`robot_lab.html`:**
  - Show the pilot's eight move scores, the teacher's move, recent agreement, the takeover share, vetoes and the pilot revision.
  - Show drift from the starting pilot.
  - Add a learn on/off toggle for the pilot, separate from the sonar model's toggle.
