# MiniMac robot lab

The lab runs on your computer. Both interfaces share the trained sonar checkpoint as a starting point. A new 3D session gets its own copy. Moving crates, replaying a recording and teaching the simulator never change the saved source weights. A running server shares its session across its tabs.

## Start

Use the unpacked lab folder with Python 3.12 and a browser with WebGL 2. The prepared kit includes the renderer, recordings and weights. No Python package installation, account, robot or internet access is needed to run it.

```sh
python3 start_lab.py
```

Open [Robot world](http://127.0.0.1:7450/) or [Robot telemetry](http://127.0.0.1:7449/). The default telemetry replay starts paused. Press Ctrl+C in the launcher terminal to stop both processes. Stop the current instances before starting new ones on the same ports.

## Teach the robot

1. Run `Forward 4, turn left, forward 2`. The robot takes ten simulated steps, including four left turns of 22.5° each. A manual step labels the movement for the sonar scan immediately before it.
2. Drag to orbit or select Follow, Robot view or Overhead. Choose **Move crate**, click a crate and then click open floor. The next scan reflects its new location. Relocating the robot or a crate clears the temporal context.
3. Compare the live movement scores with the small amber marks showing the starting model. Switch off **Learn from steps** to keep observing without updating. **Model drive** plans a route to the gold dock with the live movement scores. It drives straight and along curves that turn 22.5° or 45° per step while moving, and curves onto the dock. It turns on the spot before it sets off when it starts facing a wall or away from its exit. Once moving, the planner charges 8 for a turn on the spot (12 for sharp right), against 1 for a forward step, 1.05 for a 22.5° curve and 1.3 for a 45° curve. That is a cost preference, not a guarantee: it still turns on the spot when that gives the cheaper route, for example when every curve would make it much longer. It always finishes with its centre exactly on the dock. Its choices never become movement labels. Its observed next ranges can still train the forecast.
4. Use the arrow keys for individual steps. **Stop** cancels queued steps. **Reposition** returns to the start with learned weights intact. **Reset model** restores the starting checkpoint and layout after confirmation.
5. **Weights** saves just the simulator's current model. **Export run** saves the instruction text, starting state, sensor vectors, forecasts, actions, observations and changes needed for verification. Keep sensitive text out of instructions.

The route parser accepts forward, straight, left, right and sharp right, optional move/go/turn/drive prefixes, counts, commas and then/and. Routes are limited to 48 steps. A forward step travels 0.32 scene units. A full typed turn covers 90°. The individual buttons turn 22.5° or 45°. Typed routes, buttons and arrow keys turn in place. The simulator checks the room boundaries and crates at eight evenly spaced points along each step, including curves. A curve can clip a crate corner between two checks. The benchmark's zero collisions therefore means that no step was blocked at those eight checks. Sampling its 1,528 curved steps at 2,048 points each found one, cargo seed 7 step 37, that enters a crate by 0.00014 scene units (0.14 mm at one unit per metre) between checks. The simulator check is to be tightened under a new audit version. The session log records a curved step under the nearest turn name, the action name an in-place turn uses, and the activity panel labels it as a curve, such as Curve left. Replays use the recorded queue codes, not these names. The 3D view draws every step along its exact path and joins queued steps at a constant pace of one step per tick. Speed therefore dips near the dock, where the final curve is split into shorter steps. The view plays about 0.7 to 1.2 s behind the simulator, and up to about 3 s when the browser is busy. A route of two or more steps starts moving once two steps have arrived, about half a second after it begins. A simulator running slower than one step per tick makes the robot slow down rather than stop. A late update or a busy browser makes it ease off instead of jumping, and it catches up at no more than 1.5 times normal speed. One animation frame moves the robot by at most 0.26 s of travel, about one step length at the catch-up limit, so a long browser pause shows as a short hop followed by catch-up. Missed updates are recovered from the recent step log. If that log cannot be read within 1.2 s, the robot drives straight from where it is drawn to the simulator's position, no faster than the catch-up limit. That straight line can cut a corner of the real path. After **Stop** or a blocked step, the robot finishes the steps the simulator has already taken, eases out and ends exactly on the simulator's position. The dashed route stays until the robot reaches its end. Arrow keys and step buttons finish about 0.3 s after the simulator confirms the last press, so quick presses move the robot faster than normal speed along the same path. A press made while the previous one is still being sent is ignored. After the tab has been hidden for a second or more, the view jumps once: to the end if the route has finished, otherwise to two steps behind the newest position, and drives on from there. If the page has heard nothing from the simulator for 1.5 s, it first holds still until a fresh update arrives. Shorter absences are absorbed by the catch-up. The front camera refreshes about every 0.6 s while the robot moves. It reads pixels back asynchronously, never during an animation frame, and waits while frames are late, up to about 2.7 s between pictures. Blocked commands give no training signal. Session logs are bounded at 4,096 entries.

The scene is 3D with a ground-plane wheeled robot. Geometry determines motion and contacts. MiniMac predicts movement classes and the next 24 ranges. Its movement scores are learned from wall following in one recorded environment. A high score is not an assurance that a route will succeed. The simulator has no physical control output.

## Model and evidence

The navigation readout uses a fixed MiniMac 07 prompt and four vocabulary rows for the words forward, left, right and hard. The last word represents a sharp right turn. The final 73 features of the readout come from the current scan. The remaining prompt contribution is constant and cached. The model updates 292 output weights on labeled observations, plus 10 temporal coefficients for forecasting. The full transformer and its tied text embeddings remain unchanged. The separate assembly model adapts 12 temporal coefficients for six force and torque channels.

Both models score a pending forecast before learning from its target. Forecasts use the two latest per-channel changes and avoid extrapolating large discontinuities. Updates use bounded coefficients and clipped errors. A fresh movement label is withheld until the current scan has been classified. A frozen copy starts the comparison at the end of warm-up. A third baseline repeats the last measured vector. The dashboard shows run-wide movement accuracy, recent forecast mean absolute error (MAE), and recent p95 model execution time. The graph shows a 12-frame moving average over up to 90 recent frames. Latency excludes networking and graphics.

| Recorded comparison | Frozen | Learning | Repeat last |
|---|---:|---:|---:|
| Movement recognition, 4,092 labels | 77.39% | 94.89% | — |
| Next sonar scan MAE, 4,091 transitions | 0.190960 | 0.190935 | 0.192915 |
| Assembly MAE, 2,646 transitions | 18.36248 | 17.97718 | 17.94400 |

The sonar run uses 1,364 warm-up observations and a chronological comparison on the remaining scans. Each comparison label is used only after scoring that example. The assembly run uses 62 warm-up episodes and 189 comparison episodes, with no forecast across episode boundaries. The assembly MAE pools different raw channels and serves only as an internal benchmark. The room, time series and previous experimental passes overlap. These are replay results, with no independent robot deployment or out-of-environment evaluation. The two sources use different units. Movement recognition does not measure general language accuracy.

## Save, resume and verify

Use the telemetry **Inspect** button for an in-page snapshot. **Export JSON** records the complete replay including the warm-up. Export before switching sources or restarting. No learning occurs when a completed replay is left open.

```sh
python3 -m scripts.sensor_audit --verify runs/sonar/audit.json
python3 -m scripts.sensor_audit --verify runs/assembly/audit.json
python3 -m scripts.verify_world runs/world.json
python3 -m scripts.robot_lab --checkpoint /path/to/minimac-world-weights.json
```

The first three commands recompute the saved results. Model observations and updates are checked exactly using the same Python math runtime. Runs exported before curved driving replay with their original in-place turns. A resumed older run drives along curves only after the point where it was restored. Arrival times, timings and rejection counts are observations that cannot be independently authenticated. The last command starts the world on port 7450 from a locally saved sonar checkpoint. Stop an existing world instance first.

## Local device input

To feed the telemetry process a stream from your own sensor bridge, pipe newline-delimited JSON to standard input on a separate port. Each object has a monotonically increasing integer seq and a values array. Use 24 numbers in the interval [0, 6] for sonar in clockwise order starting at the front, or six numbers in [-10000, 10000] for wrench. Optional sonar action labels are Move-Forward, Slight-Left-Turn, Slight-Right-Turn and Sharp-Right-Turn. An unlabelled scan can train prediction from subsequent observations. Only use labels from a trusted independent source.

```sh
python3 -m scripts.live_sensors --stdin --source wrench --port 7451
```

Paste a frame per line and open http://127.0.0.1:7451/ to observe it.

```json
{"seq":0,"values":[0,-1,62,0,0,1],"boundary":true}
{"seq":1,"values":[1,-2,60,0,1,0]}
{"seq":2,"values":[2,-1,58,1,0,-1]}
```

Lines are limited to 4,096 bytes. Gaps and explicit boundaries discard pending transitions. Duplicate and stale sequence numbers are rejected. Live audits cover the current segment of at most 8,192 frames. Supply `--resume /path/to/minimac-weights.json` for a prior telemetry snapshot from the same ordered stream. An input bridge and timing on real hardware still need to be tested.

## Data and reproduction

- [Wall-Following Robot Navigation Data](https://archive.ics.uci.edu/dataset/194/wall+following+robot+navigation+data), Ananda Freire, Marcus Veloso and Guilherme Barreto (2009), DOI [10.24432/C57C8W](https://doi.org/10.24432/C57C8W), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Only the 24-sensor file is used. 1× plays at 9 Hz, 12× targets 108 Hz.
- [Robot Execution Failures](https://archive.ics.uci.edu/dataset/138/robot+execution+failures), Luis Lopes and Luis Camarinha-Matos (1998), DOI [10.24432/C5M89N](https://doi.org/10.24432/C5M89N), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The five LP data files yield 251 unique 15-frame sequences after removing 212 duplicate sequences irrespective of label. The assembly replay uses the dashboard playback rate, independent of the original sensor clock.
- The kit includes data-only archives with the original text members. It omits executable files, duplicates in alternate formats and unrelated archive entries. Audit hashes identify the original UCI downloads. The loader also checks the hashes of sanitized archives. The locally bundled Three.js 0.169.0 renderer is distributed under the MIT license in `data/robots-10/three-LICENSE.txt`.

In the full MiniMac checkout, `python3 -m scripts.sensor_language --tokenizer /path/to/wikitext_8k_byte_level` extracts the small readout from the existing 07 checkpoint. Add `--check /path/to/sonar/audit.json` to compare its probabilities to a private copy of the full output layer. The portable lab needs neither PyTorch nor the original 727 MB checkpoint. To reproduce the input files from scratch, save the [navigation archive](https://archive.ics.uci.edu/static/public/194/wall+following+robot+navigation+data.zip) and [assembly archive](https://archive.ics.uci.edu/static/public/138/robot+execution+failures.zip) as `data/robots-10/scitos.zip` and `data/robots-10/assembly.zip`. The 3D server additionally expects `three.module.min.js` and `sonar-weights.json` beside them.
