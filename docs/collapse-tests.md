# The two collapse tests

**Words used here.** The *heavy lane* is the single queue on the one shared machine for jobs that use Python, the GPU or model weights; its jobs ran one at a time, in pieces of at most four minutes.

**Both collapse tests gave the predictor and the constant-velocity opponent the future: measured motion in collapse-01, and in collapse-02 future paces that are only offered when the path is clear. Their horizon and rollout-beats-opponent results are not clean. The verdicts on rank and spread (collapse or not) do not depend on actions, and stand.**

More precisely: rank, spread and the probe from the present are measured on the encoder alone, with no actions. But the encoder was trained beside a predictor that saw the future, so a clean rerun may still move them.

Why future paces leak: the rover decides its pace again every second (`STEER_S=1`, paces 1, 0.5 and 0 in `scripts/ground.js`). `paceFor` offers a pace below 1 only when `pathClear`. A pace below 1 at t+3 therefore says the path was clear at t+3.

## What was run

| | collapse-01 | collapse-02 |
|---|---|---|
| Data | `data/motion-smoke-01`, 18 episodes | `data/motion-smoke-02`, 18 episodes |
| Held out | boston, kyiv, mexico-city | boston, kyiv, mexico-city |
| Actions given to the predictor, t+1 to t+8 | measured speed, acceleration and turn | pace |
| Opponent's own travel | sum of the measured future speeds | top speed × sum of the future paces |
| Seeds | 7 (untrained: 7 and 8) | 7, 8 and 9 for EMA, SIGReg and untrained; 7 for the rest |
| Code | `scripts/collapse_experiment.py` at bb10596 and 18edb53 | the same after 9c64b4f |

## Verdicts

Rank counts as collapse below 4 and as healthy from 16. "Present" is the R² of a linear probe on the surroundings now, read from the encoder: the untrained encoder gets 0.34 to 0.41, and the raw inputs about 0.82.

| Variant | collapse-01 | collapse-02 |
|---|---|---|
| None | collapse (std fell to 0.13 of its peak; present 0.09) | collapse (0.13 of peak; present 0.14) |
| Stop-gradient | partial (rank 12.1) | collapse (rank 11.8; present 0.33, under untrained) |
| EMA | partial (rank 36.6; present 0.61) | partial in 3 of 3 seeds (rank 35 to 36; present 0.58 to 0.66) |
| SIGReg λ 0.05 | partial (rank 37.8; present 0.55) | partial in 3 of 3 seeds (rank 37 to 38; present 0.53 to 0.54) |
| VISReg | partial (rank 28.2; present 0.51) | partial (rank 28.6; present 0.53) |

No variant was healthy: none reached 0.9 of the raw inputs' present R². The horizons in collapse-02 (8 s for SIGReg in 3 of 3 seeds and EMA seed 9) are among the results that are not clean.

The clean follow-up is readouts-01 (`scripts/readouts_experiment.py`). By default every arm gets only the pace known at the anchor. One run with future paces sits in a separate folder, labelled leaky, to show how large the leak is.

## Readouts-01 at 4,000 steps

The data is 970 episodes of motion-02. The test set is 317,198 rows from Boston, Kyiv, Mexico City and Sydney, which no arm learned from. Every learned arm was run with three seeds.

- **R1 against R0, constant velocity and R0abs.** R1 is the direct head: a linear readout plus an MLP. It beats all three opponents on blocked, progress and close at 3 s, and is worse on none. That holds pooled, in each of the four cities, and at a tenth, a third and all of the training episodes.
- **R2 against R1.** R2 adds the latent encoder and predictor. It beats R1 on nothing. Pooled, it is worse on blocked at 3 s, blocked at 5 s and progress at 5 s.
- **Not settled.** Every R1 and R2 run on a third and on all of the episodes stopped at the 4,000-step cap, not by patience.
- **The leak.** Future paces cut R1's error by about half on progress at 3 s (0.41 to 0.21) and by a quarter on stops at 1 s. The clean default was needed.

## Readouts-01, longer runs: what counts, fixed before they run

- **Runs.**
  - Arms and seeds: R1 and R2, on a third and on all of the episodes, seeds 1, 2 and 3.
  - Length: the cap is 16,000 steps. Patience is unchanged at 6 checks, one check every 250 steps.
  - Resuming: each run continues from its saved state at 4,000 steps (weights, optimiser, sampler and generator).
  - Where the best check came before step 4,000, the run continues from those best weights with the optimiser state of step 4,000. Each such run is listed.
  - The runs go in pieces in the heavy lane, the same as before.
- **Judged measures.** Blocked, progress and close, at 3 s and at 5 s, pooled over the four held-out cities. The verdict is taken on all of the episodes. The third is reported beside it but not judged.
- **What counts.**
  - R2 earns its place only if it beats R1 on at least one judged measure and is worse on none.
  - Beating or being worse means a gap in the means larger than the seed spread, which is the larger range of the two arms' three seeds.
  - If R2 does not earn its place, the direct head is what we build on, and the latent stays a research arm.
- **No third try.** No run with other settings is made after these results have been seen. A run that still reaches 16,000 steps is reported as stopped at the cap.
- **Crowded and clear moments.** The same test rows are split by what the rover senses at the anchor:
  - crowded: a body (person, car or machine) within 20 m;
  - clear: none.

  R1 is compared with constant velocity on each part. This table is reported, and it is not a verdict.

## Readouts-01, longer runs: result

- **How the runs ended.** All twelve ended by patience, none at the cap:
  - R1 on all episodes: 8,500 to 12,250 steps;
  - R2 on all episodes: 6,500 to 11,500 steps;
  - R1 and R2 on a third: 4,750 to 7,750 steps.
- **Verdict.** R2 beats R1 on no judged measure. Pooled, on all of the episodes, it is worse on four of the six: blocked and progress at 3 s, and blocked and progress at 5 s. **In this set-up the latent added nothing, and the direct head is what we build on for these forecasts.**
- **How far the verdict reaches** (added 2026-12-16):
  - R2's head was given the whole raw row as well as the latent: it reads `linear(row) + mlp(row, latent, rollouts)`. So the latent could only add to an input that already held everything the encoder saw.
  - There were 1,001,506 labelled rows. With that many labels, a direct head leaves little for a latent to supply.
  - The row is already a hand-made summary of the scene: speeds, the nearest eight bodies, crossings and free cells, as the simulator measures them.
  - The encoder was small: two layers of 256 and 64 latent values. It was trained together with the labelled loss, and its own rank and present were never measured. Trained alone in collapse-02, the same encoder never became healthy: the best variants reached a present of 0.53 to 0.66, against 0.82 from the raw inputs.
  - It is not MiniMac's hidden space.
  - So the test says nothing about four cases:
    - a healthy latent;
    - few labels;
    - inputs with no hand-made row, such as a camera;
    - MiniMac's hidden state.

    The test for the first two is planned in `latent-few-labels.md`.
  - The rule fixed before the runs (above) also said that the latent stays a research arm. That went further than this test can show, and it is withdrawn.
- **R1 against the opponents.** R1 still beats the ridge, constant velocity and R0abs on blocked, progress and close at 3 s. That holds pooled, in each of the four cities, and on a third of the episodes.
- **Longer training of R1.** Against 4,000 steps it improved a little: stops at 1 s .0152 to .0147, progress at 8 s 1.66 to 1.63 m, close at 3 s .0100 to .0096.
- **Crowded and clear.** Against constant velocity, R1 removes 47 to 74% of the error where a body is within 20 m, and 46 to 65% where none is. Close is the exception on clear pavements: there it is level, because almost nothing comes within 1 m.

**How the resumed runs ended.**
- Seven runs resumed with part of their patience already used, so they had fewer than six checks left.
- Three runs on a third of the episodes stopped without improving after the resume: R1 seed 1, R2 seed 1 and R2 seed 3.
- Every run on all of the episodes, the share the verdict is taken on, improved after resuming and then had six checks without improvement.
